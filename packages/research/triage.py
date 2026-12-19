"""Bounded local collection and advisory rules triage."""

import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import time
import unicodedata

from store import document_id, insert_evidence, normalize_evidence, read_text, require_fields

MAX_ITEMS = 32
POLICY_VERSION = 1
PROJECT_SCOPE = "empire-research"
RUN_ID = re.compile(r"[a-z0-9][a-z0-9_-]{0,62}")
WORKER = Path(__file__).resolve().parents[1] / "intelligence-gateway" / "worker" / "decision_worker.py"
WORKER_TIMEOUT_SECONDS = 5

SCHEMA = """
CREATE TABLE IF NOT EXISTS research_runs (
    id TEXT PRIMARY KEY NOT NULL,
    topic_terms TEXT NOT NULL,
    max_items INTEGER NOT NULL CHECK (max_items BETWEEN 1 AND 32),
    policy_version INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS research_queue (
    run_id TEXT NOT NULL REFERENCES research_runs(id),
    item_id TEXT NOT NULL,
    evidence TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'shortlisted', 'filtered', 'needs_review')),
    advisory TEXT,
    claim_id TEXT REFERENCES evidence_claims(id),
    observation_id TEXT REFERENCES evidence_observations(id),
    PRIMARY KEY (run_id, item_id)
);
CREATE TABLE IF NOT EXISTS research_filter_reviews (
    run_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    relevant INTEGER NOT NULL CHECK (relevant IN (0, 1)),
    notes TEXT NOT NULL,
    PRIMARY KEY (run_id, item_id),
    FOREIGN KEY (run_id, item_id) REFERENCES research_queue(run_id, item_id)
);
"""


def normalized_words(text):
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def get_run(db, run_id):
    run = db.execute("SELECT * FROM research_runs WHERE id = ?", (run_id,)).fetchone()
    if run is None:
        raise ValueError("Unknown research run")
    return run


def create_run(db, value):
    require_fields(value, {"run_id", "max_items", "topic_terms"}, "Run")
    run_id, max_items, terms = value["run_id"], value["max_items"], value["topic_terms"]
    if not isinstance(run_id, str) or not RUN_ID.fullmatch(run_id):
        raise ValueError("Use a lowercase research run ID")
    if type(max_items) is not int or not 1 <= max_items <= MAX_ITEMS:
        raise ValueError(f"Set max_items between 1 and {MAX_ITEMS}")
    if not isinstance(terms, list) or not 1 <= len(terms) <= 10:
        raise ValueError("Supply 1–10 topic terms")
    normalized = sorted({normalized_words(read_text(term, "Topic term", 80)) for term in terms})
    if any(not re.search(r"\w", term) for term in normalized):
        raise ValueError("Topic terms must contain a word")
    topic_terms = json.dumps(normalized)
    with db:
        db.execute("INSERT INTO research_runs VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
                   (run_id, topic_terms, max_items, POLICY_VERSION))
        run = get_run(db, run_id)
        if (run["topic_terms"], run["max_items"], run["policy_version"]) != (topic_terms, max_items, POLICY_VERSION):
            raise ValueError("Run ID already has a different policy")
    return run_report(db, run_id)


def enqueue(db, run_id, value):
    require_fields(value, {"cost_sek_minor", "evidence"}, "Intake packet")
    if type(value["cost_sek_minor"]) is not int or value["cost_sek_minor"] != 0:
        raise ValueError("Collection requires 0 SEK in new spend")
    evidence = normalize_evidence(value["evidence"])
    item_id = document_id(evidence)
    with db:
        # Serialize the replay lookup, quota check, and insertion across collectors.
        db.execute("BEGIN IMMEDIATE")
        run = get_run(db, run_id)
        existing = db.execute("SELECT state FROM research_queue WHERE run_id = ? AND item_id = ?",
                              (run_id, item_id)).fetchone()
        if existing:
            return {"run_id": run_id, "item_id": item_id, "state": existing["state"]}
        count = db.execute("SELECT count(*) FROM research_queue WHERE run_id = ?", (run_id,)).fetchone()[0]
        if count >= run["max_items"]:
            raise ValueError("Research run item budget exhausted")
        db.execute("INSERT INTO research_queue (run_id, item_id, evidence) VALUES (?, ?, ?)",
                   (run_id, item_id, json.dumps(evidence)))
    return {"run_id": run_id, "item_id": item_id, "state": "queued"}


def matched_terms(evidence, terms):
    source = evidence["source"]
    fields = [normalized_words(source[field]) for field in ("title", "text")]
    return [term for term in terms if any(re.search(rf"(?<!\w){re.escape(term)}(?!\w)", field) for field in fields)]


def classify(matches_by_item):
    deadline = time.time_ns() // 1_000_000 + 4000
    requests = [
        {
            "request_id": item_id, "project_id": PROJECT_SCOPE, "task_type": "research.relevance",
            "schema_version": 1, "policy_version": POLICY_VERSION, "deadline_ms": deadline,
            "context": {"evidence_matches": bool(matches)},
            "question": {"kind": "choice", "labels": [
                {"id": "irrelevant", "definition": "No configured term matched"},
                {"id": "relevant", "definition": "A configured term matched"},
            ]},
        }
        for item_id, matches in matches_by_item.items()
    ]
    try:
        # The worker receives only booleans derived from local rules and fixed protocol metadata.
        result = subprocess.run(
            [sys.executable, "-I", "-B", str(WORKER), "--gateway", PROJECT_SCOPE], env={}, check=True,
            input="".join(json.dumps(request) + "\n" for request in requests), text=True,
            capture_output=True, timeout=WORKER_TIMEOUT_SECONDS,
        )
        replies = [json.loads(line) for line in result.stdout.splitlines()]
    except (OSError, ValueError, subprocess.SubprocessError):
        raise ValueError("Local research rules worker failed; queued items remain available for retry") from None
    if len(replies) != len(requests):
        raise ValueError("Invalid research worker reply count")
    decisions = {}
    for request, reply in zip(requests, replies):
        item_id = request["request_id"]
        if (not isinstance(reply, dict) or reply.get("request_id") != item_id
                or reply.get("schema_version") != 1 or reply.get("policy_version") != POLICY_VERSION):
            raise ValueError("Invalid research worker reply envelope")
        state = "needs_review"
        expected = "relevant" if matches_by_item[item_id] else "irrelevant"
        audit = reply.get("audit")
        if (not isinstance(audit, dict) or audit.get("task_type") != "research.relevance"
                or audit.get("selected_provider") != reply.get("route") or audit.get("cost_sek_minor") != 0
                or audit.get("outcome") not in ("accepted", "defer")):
            raise ValueError("Invalid research gateway audit")
        if (reply.get("status") == "decision" and reply.get("validation_status") == "valid"
                and reply.get("route") == "rules" and reply.get("model_version") == "1"
                and reply.get("decision") == expected and audit["outcome"] == "accepted"):
            state = "shortlisted" if expected == "relevant" else "filtered"
        decisions[item_id] = (state, {
            "matched_terms": matches_by_item[item_id],
            "decision": expected if state != "needs_review" else None,
            "route": reply["route"],
            "model_version": reply.get("model_version") if state != "needs_review" else None,
            "policy_version": POLICY_VERSION,
            "gateway": audit,
        })
    return decisions


def triage_run(db, run_id):
    run = get_run(db, run_id)
    if run["policy_version"] != POLICY_VERSION:
        raise ValueError("Unsupported research run policy version")
    items = {
        row["item_id"]: json.loads(row["evidence"]) for row in db.execute(
            "SELECT item_id, evidence FROM research_queue WHERE run_id = ? AND state = 'queued' ORDER BY item_id",
            (run_id,),
        )
    }
    if not items:
        return run_report(db, run_id)
    terms = json.loads(run["topic_terms"])
    decisions = classify({item_id: matched_terms(evidence, terms) for item_id, evidence in items.items()})
    with db:
        db.execute("BEGIN IMMEDIATE")
        for item_id, evidence in items.items():
            state, advisory = decisions[item_id]
            receipt = insert_evidence(db, evidence)
            db.execute("""
                UPDATE research_queue SET state = ?, advisory = ?, claim_id = ?, observation_id = ?
                WHERE run_id = ? AND item_id = ? AND state = 'queued'
            """, (state, json.dumps(advisory), receipt["claim_id"], receipt["observation_id"], run_id, item_id))
    return run_report(db, run_id)


def review_item(db, run_id, value):
    require_fields(value, {"item_id", "relevant", "notes"}, "Filter review")
    item_id, relevant = value["item_id"], value["relevant"]
    if not isinstance(item_id, str) or not re.fullmatch(r"[a-f0-9]{64}", item_id) or type(relevant) is not bool:
        raise ValueError("Review requires an item ID and a boolean relevance decision")
    notes = read_text(value["notes"], "Review notes", 1000)
    with db:
        db.execute("BEGIN IMMEDIATE")
        item = db.execute("SELECT state FROM research_queue WHERE run_id = ? AND item_id = ?",
                          (run_id, item_id)).fetchone()
        if not item or item["state"] == "queued":
            raise ValueError("Review requires a triaged item in this run")
        db.execute("INSERT INTO research_filter_reviews VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
                   (run_id, item_id, relevant, notes))
        review = db.execute("SELECT relevant, notes FROM research_filter_reviews WHERE run_id = ? AND item_id = ?",
                            (run_id, item_id)).fetchone()
        if tuple(review) != (relevant, notes):
            raise ValueError("Item already has a different review")
    return run_report(db, run_id)


# Triage accepts results from rules version 1 only, so items triaged before advisories named a version used it.
LEGACY_MODEL_VERSION = "1"
MAX_OUTCOMES = 10000


def reviewed_outcomes(db):
    """Reviewed items as verified gateway outcomes for Core's drift review. No evidence, notes or identifiers leave:
    each item is keyed by a hash of its run and item IDs."""
    outcomes = []
    for row in db.execute("""
        SELECT queue.run_id, queue.item_id, queue.state, queue.advisory, review.relevant
        FROM research_queue AS queue JOIN research_filter_reviews AS review USING (run_id, item_id)
        ORDER BY queue.run_id, queue.item_id LIMIT ?
    """, (MAX_OUTCOMES,)):
        advisory = json.loads(row["advisory"]) if row["advisory"] else {}
        decided = row["state"] in ("shortlisted", "filtered")
        outcomes.append({
            "key": outcome_key(row["run_id"], row["item_id"]),
            "task_type": "research.relevance",
            "model_version": advisory.get("model_version") or LEGACY_MODEL_VERSION,
            # Items left for review are the gateway abstaining.
            "decision": ("relevant" if row["state"] == "shortlisted" else "irrelevant") if decided else None,
            "verified": "relevant" if row["relevant"] else "irrelevant",
        })
    return {"source": "research_filter_review", "outcomes": outcomes}


REVIEW_QUEUE_LIMIT = 20
PHONE_REVIEW_NOTES = "Reviewed on the phone"


def outcome_key(run_id, item_id):
    return hashlib.sha256(f"{run_id}\n{item_id}".encode()).hexdigest()


def review_queue(db, limit=REVIEW_QUEUE_LIMIT):
    """Triaged items that have no review yet, for a blind review on the phone. The filter's decision and matched
    terms are left out so they cannot anchor the answer, and items are ordered by their outcome key so shortlisted,
    filtered-out and undecided items mix instead of the shortlist coming first."""
    rows = db.execute("""
        SELECT queue.run_id, queue.item_id, queue.evidence, run.topic_terms
        FROM research_queue AS queue
        JOIN research_runs AS run ON run.id = queue.run_id
        LEFT JOIN research_filter_reviews AS review USING (run_id, item_id)
        WHERE queue.state != 'queued' AND review.item_id IS NULL
    """).fetchall()
    rows.sort(key=lambda row: outcome_key(row["run_id"], row["item_id"]))
    reviewed = db.execute("SELECT count(*) FROM research_filter_reviews").fetchone()[0]
    items = []
    for row in rows[:limit]:
        evidence = json.loads(row["evidence"])
        source = evidence["source"]
        items.append({
            "run_id": row["run_id"], "item_id": row["item_id"], "topic_terms": json.loads(row["topic_terms"]),
            "title": source["title"], "url": source["url"], "published_on": source["published_on"],
            "retrieved_on": source["retrieved_on"], "kind": source["kind"], "text": source["text"],
            "claim": evidence["claim"],
        })
    return {"pending": len(rows), "reviewed": reviewed, "items": items}


def run_report(db, run_id):
    run = get_run(db, run_id)
    items = []
    quality = {"reviewed": 0, "missed_relevant": 0, "shortlisted_irrelevant": 0}
    for row in db.execute("""
        SELECT queue.*, review.relevant, review.notes
        FROM research_queue AS queue
        LEFT JOIN research_filter_reviews AS review USING (run_id, item_id)
        WHERE queue.run_id = ? ORDER BY queue.item_id
    """, (run_id,)):
        evidence = json.loads(row["evidence"])
        reviewed = row["relevant"] is not None
        if reviewed:
            quality["reviewed"] += 1
            quality["missed_relevant"] += row["state"] == "filtered" and bool(row["relevant"])
            quality["shortlisted_irrelevant"] += row["state"] == "shortlisted" and not row["relevant"]
        items.append({
            "item_id": row["item_id"], "state": row["state"],
            "claim_id": row["claim_id"], "observation_id": row["observation_id"],
            "evidence": evidence, "advisory": json.loads(row["advisory"]) if row["advisory"] else None,
            "review": {"relevant": bool(row["relevant"]), "notes": row["notes"]} if reviewed else None,
        })
    return {
        "run_id": run_id, "max_items": run["max_items"], "topic_terms": json.loads(run["topic_terms"]),
        "policy_version": run["policy_version"], "spent_sek_minor": 0, "items": items, "filter_review": quality,
    }

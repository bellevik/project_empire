"""The mechanism library (P12-02): recurring patterns and cycles, each tied to dated evidence.

A pattern is a mechanism seen in at least two separate claims, such as a compact shareable result. A cycle is a
mechanism whose occurrences repeat over time, such as the yearly rotation of sort-game mechanics found in P22-01:
it needs at least two observations in different periods. Every observation names a claim already in the evidence
store and the period it describes, so the library grows from research the store has verified, not from memory.
Entries are append-only: a mechanism's name and summary never change, and later research only adds observations.
"""

import json
import re

from store import read_text, require_fields

SLUG = re.compile(r"[a-z0-9][a-z0-9-]{0,47}")
CLAIM_ID = re.compile(r"[a-f0-9]{64}")
PERIOD = re.compile(r"[0-9]{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12][0-9]|3[01]))?)?")
KINDS = ("pattern", "cycle")
MAX_OBSERVATIONS = 12
EVIDENCE_LIMIT = 60

SCHEMA = """
CREATE TABLE IF NOT EXISTS mechanisms (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('pattern', 'cycle')),
    name TEXT NOT NULL,
    summary TEXT NOT NULL,
    recurs_every_days INTEGER,
    recorded_by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mechanism_observations (
    mechanism_id TEXT NOT NULL REFERENCES mechanisms(id),
    claim_id TEXT NOT NULL REFERENCES evidence_claims(id),
    period TEXT NOT NULL,
    note TEXT NOT NULL,
    recorded_by TEXT NOT NULL,
    PRIMARY KEY (mechanism_id, claim_id, period)
);
"""


def normalize_mechanism(value):
    require_fields(value, {"mechanism_id", "kind", "name", "summary", "recurs_every_days", "observations"}, "Mechanism")
    if not isinstance(value["mechanism_id"], str) or not SLUG.fullmatch(value["mechanism_id"]):
        raise ValueError("mechanism_id must be a lowercase identifier of 1–48 characters")
    if value["kind"] not in KINDS:
        raise ValueError("A mechanism is a pattern or a cycle")
    every = value["recurs_every_days"]
    if every is not None and (value["kind"] != "cycle" or type(every) is not int or not 1 <= every <= 3650):
        raise ValueError("recurs_every_days is null, or 1–3650 for a cycle")
    observations = value["observations"]
    if not isinstance(observations, list) or not 1 <= len(observations) <= MAX_OBSERVATIONS:
        raise ValueError(f"Supply 1–{MAX_OBSERVATIONS} observations")
    normalized = []
    for item in observations:
        require_fields(item, {"claim_id", "period", "note"}, "Observation")
        if not isinstance(item["claim_id"], str) or not CLAIM_ID.fullmatch(item["claim_id"]):
            raise ValueError("An observation names one evidence claim ID")
        if not isinstance(item["period"], str) or not PERIOD.fullmatch(item["period"]):
            raise ValueError("An observation's period is YYYY, YYYY-MM or YYYY-MM-DD")
        normalized.append({"claim_id": item["claim_id"], "period": item["period"],
                           "note": read_text(item["note"], "Observation note", 300)})
    return {
        "mechanism_id": value["mechanism_id"], "kind": value["kind"],
        "name": read_text(value["name"], "Mechanism name", 80),
        "summary": read_text(value["summary"], "Mechanism summary", 600),
        "recurs_every_days": every, "observations": normalized,
    }


def insert_mechanism(db, mechanism, recorded_by):
    """Records a mechanism or adds observations to it, inside the caller's transaction. Returns new observations."""
    existing = db.execute("SELECT kind, name, summary, recurs_every_days FROM mechanisms WHERE id = ?",
                          (mechanism["mechanism_id"],)).fetchone()
    core = (mechanism["kind"], mechanism["name"], mechanism["summary"], mechanism["recurs_every_days"])
    if existing and tuple(existing) != core:
        raise ValueError(f"Mechanism {mechanism['mechanism_id']} already exists with a different description")
    claims = sorted({item["claim_id"] for item in mechanism["observations"]})
    placeholders = ", ".join("?" for _ in claims)
    found = db.execute(f"SELECT count(*) FROM evidence_claims WHERE id IN ({placeholders})", claims).fetchone()[0]
    if found != len(claims):
        raise ValueError(f"Mechanism {mechanism['mechanism_id']} cites an unknown evidence claim")
    stored = [] if not existing else [tuple(row) for row in db.execute(
        "SELECT claim_id, period FROM mechanism_observations WHERE mechanism_id = ?", (mechanism["mechanism_id"],))]
    merged = set(stored) | {(item["claim_id"], item["period"]) for item in mechanism["observations"]}
    if len(merged) > MAX_OBSERVATIONS * 4:
        raise ValueError(f"Mechanism {mechanism['mechanism_id']} has too many observations")
    if mechanism["kind"] == "pattern" and len({claim for claim, _ in merged}) < 2:
        raise ValueError(f"Pattern {mechanism['mechanism_id']} needs observations from at least two claims")
    if mechanism["kind"] == "cycle" and len({period for _, period in merged}) < 2:
        raise ValueError(f"Cycle {mechanism['mechanism_id']} needs observations in at least two periods")
    if not existing:
        db.execute("INSERT INTO mechanisms VALUES (?, ?, ?, ?, ?, ?)", (mechanism["mechanism_id"], *core, recorded_by))
    added = 0
    for item in mechanism["observations"]:
        cursor = db.execute(
            "INSERT INTO mechanism_observations VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
            (mechanism["mechanism_id"], item["claim_id"], item["period"], item["note"], recorded_by))
        added += cursor.rowcount
    return added


def record_mechanisms(db, value, recorded_by):
    if not isinstance(value, dict) or set(value) != {"mechanisms"} or not isinstance(value["mechanisms"], list) \
            or not 1 <= len(value["mechanisms"]) <= 32:
        raise ValueError('Supply {"mechanisms": [...]} with 1–32 mechanisms')
    mechanisms = [normalize_mechanism(item) for item in value["mechanisms"]]
    if len({item["mechanism_id"] for item in mechanisms}) != len(mechanisms):
        raise ValueError("Each mechanism appears once")
    recorded_by = read_text(recorded_by, "Recorded by", 100)
    with db:
        db.execute("BEGIN IMMEDIATE")
        added = sum(insert_mechanism(db, item, recorded_by) for item in mechanisms)
    return {"mechanisms": len(mechanisms), "observations_added": added, "library_size": library_size(db)}


def library_size(db):
    return db.execute("SELECT count(*) FROM mechanisms").fetchone()[0]


def library(db):
    """The whole library with each observation's claim and its newest source, oldest mechanism first."""
    mechanisms = {row["id"]: {
        "mechanism_id": row["id"], "kind": row["kind"], "name": row["name"], "summary": row["summary"],
        "recurs_every_days": row["recurs_every_days"], "recorded_by": row["recorded_by"], "observations": [],
    } for row in db.execute("SELECT * FROM mechanisms ORDER BY rowid")}
    for row in db.execute("""
        SELECT item.mechanism_id, item.claim_id, item.period, item.note, claim.text AS claim,
            (SELECT observation.url FROM evidence_links AS link
             JOIN evidence_observations AS observation ON observation.id = link.observation_id
             WHERE link.claim_id = item.claim_id ORDER BY observation.retrieved_on DESC, observation.id LIMIT 1) AS url
        FROM mechanism_observations AS item JOIN evidence_claims AS claim ON claim.id = item.claim_id
        ORDER BY item.mechanism_id, item.period, item.claim_id
    """):
        mechanisms[row["mechanism_id"]]["observations"].append({
            "claim_id": row["claim_id"], "period": row["period"], "note": row["note"], "claim": row["claim"],
            "source_url": row["url"],
        })
    return list(mechanisms.values())


def recent_evidence(db, limit=EVIDENCE_LIMIT):
    """Claims from triaged research the owner has not marked irrelevant, newest retrieval first."""
    rows = db.execute("""
        SELECT queue.claim_id, queue.evidence, queue.state
        FROM research_queue AS queue
        LEFT JOIN research_filter_reviews AS review ON review.run_id = queue.run_id AND review.item_id = queue.item_id
        WHERE queue.claim_id IS NOT NULL AND coalesce(review.relevant, queue.state = 'shortlisted') = 1
    """).fetchall()
    seen, items = set(), []
    for row in rows:
        if row["claim_id"] in seen:
            continue
        seen.add(row["claim_id"])
        source = json.loads(row["evidence"])["source"]
        items.append({"claim_id": row["claim_id"], "claim": json.loads(row["evidence"])["claim"],
                      "title": source["title"], "url": source["url"], "published_on": source["published_on"],
                      "retrieved_on": source["retrieved_on"]})
    items.sort(key=lambda item: (item["retrieved_on"], item["claim_id"]), reverse=True)
    return items[:limit]

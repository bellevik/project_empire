"""Invention rounds (P12-02): an inventor proposes concepts from the mechanism library, a separate skeptic reviews
them, and deterministic rules decide which reach the owner as comparable proposals.

Both agents' files are untrusted. Each is read without following links, checked whole before anything is written,
and only the listed fields are kept. A concept must combine at least two mechanisms from the library and carry its
own prior-art and rights check; the skeptic adds its own search, a counterargument, a cheap falsification test and
scores. Any prior art the inventor or skeptic calls the same product rejects the concept as a copy. The ranking uses
the moonshot weights of the opportunity screen. Text from either agent is shown to the owner and never executed.
"""

from datetime import date
import json
import os
import re

from mechanisms import (
    SLUG as MECHANISM_SLUG, insert_mechanism, library, normalize_mechanism, recent_evidence,
)
from opportunities import CRITERIA, OWNER_TIME_TARGET_MINUTES, SPEND_CAP_SEK_MINOR, WEIGHTS, integer
from store import canonical_url, document_id, read_date, read_text, require_fields
from triage import normalized_words

ROUND_ID = re.compile(r"invent-[0-9]{8}")
CONCEPT_ID = re.compile(r"invent-[0-9]{8}-[1-5]")
FORMS = ("game", "website", "app", "service")
SIMILARITY = ("same", "close", "distant")
RIGHTS_RISK = ("low", "medium", "high")
DECISIONS = ("pursue", "decline")
PROPOSAL_LIMIT = 3
MAX_MINOR = 10**12
MAX_HANDOFF_BYTES = 256 * 1024

SCHEMA = """
CREATE TABLE IF NOT EXISTS invention_rounds (
    id TEXT PRIMARY KEY NOT NULL,
    max_concepts INTEGER NOT NULL CHECK (max_concepts BETWEEN 1 AND 5),
    import_key TEXT
);
CREATE TABLE IF NOT EXISTS concepts (
    id TEXT PRIMARY KEY NOT NULL,
    round_id TEXT NOT NULL REFERENCES invention_rounds(id),
    title_key TEXT NOT NULL UNIQUE,
    document TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS concept_reviews (
    concept_id TEXT PRIMARY KEY NOT NULL REFERENCES concepts(id),
    document TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS concept_decisions (
    concept_id TEXT PRIMARY KEY NOT NULL REFERENCES concepts(id),
    decision TEXT NOT NULL CHECK (decision IN ('pursue', 'decline')),
    decided_on TEXT NOT NULL
);
"""


def get_round(db, round_id):
    if not isinstance(round_id, str) or not ROUND_ID.fullmatch(round_id):
        raise ValueError("Round IDs look like invent-YYYYMMDD")
    row = db.execute("SELECT * FROM invention_rounds WHERE id = ?", (round_id,)).fetchone()
    if not row:
        raise ValueError("Unknown invention round")
    return row


def create_round(db, value):
    """Creates a round, or returns the same one again, and its briefing for the inventor."""
    require_fields(value, {"round_id", "max_concepts"}, "Invention round")
    round_id = value["round_id"]
    if not isinstance(round_id, str) or not ROUND_ID.fullmatch(round_id):
        raise ValueError("Round IDs look like invent-YYYYMMDD")
    max_concepts = integer(value["max_concepts"], "max_concepts", 1, 5)
    with db:
        db.execute("BEGIN IMMEDIATE")
        existing = db.execute("SELECT max_concepts FROM invention_rounds WHERE id = ?", (round_id,)).fetchone()
        if existing and existing["max_concepts"] != max_concepts:
            raise ValueError("Round already exists with a different concept cap")
        db.execute("INSERT INTO invention_rounds (id, max_concepts) VALUES (?, ?) ON CONFLICT DO NOTHING",
                   (round_id, max_concepts))
    return {
        "round_id": round_id, "max_concepts": max_concepts, "mechanisms": library(db),
        "evidence": recent_evidence(db),
        "earlier_concepts": [json.loads(row["document"])["title"] for row in db.execute(
            "SELECT document FROM concepts ORDER BY id")],
    }


def prior_art(value, minimum, today):
    if not isinstance(value, list) or not minimum <= len(value) <= 6:
        raise ValueError(f"Supply {minimum}–6 prior-art entries")
    entries = []
    for entry in value:
        require_fields(entry, {"url", "title", "retrieved_on", "similarity", "difference"}, "Prior art")
        if entry["similarity"] not in SIMILARITY:
            raise ValueError("Prior-art similarity is same, close or distant")
        retrieved = read_date(entry["retrieved_on"], "Prior-art retrieval date")
        if retrieved > today:
            raise ValueError("A prior-art retrieval date is in the future")
        entries.append({"url": canonical_url(entry["url"]), "title": read_text(entry["title"], "Prior-art title", 300),
                        "retrieved_on": retrieved, "similarity": entry["similarity"],
                        "difference": read_text(entry["difference"], "Prior-art difference", 400)})
    return entries


def normalize_concept(value, known_mechanisms, today):
    require_fields(value, {
        "title", "form", "hook", "description", "mechanism_ids", "audience", "what_is_new", "first_test",
        "prior_art", "rights",
    }, "Concept")
    ids = value["mechanism_ids"]
    if not isinstance(ids, list) or not 2 <= len(ids) <= 4 or len(set(map(str, ids))) != len(ids) or any(
            not isinstance(item, str) or not MECHANISM_SLUG.fullmatch(item) for item in ids):
        raise ValueError("A concept combines 2–4 different mechanisms")
    unknown = [item for item in ids if item not in known_mechanisms]
    if unknown:
        raise ValueError(f"Unknown mechanism: {unknown[0]}")
    if value["form"] not in FORMS:
        raise ValueError(f"Form is one of {', '.join(FORMS)}")
    rights = value["rights"]
    require_fields(rights, {"names_checked", "original_assets_only", "notes"}, "Rights check")
    if type(rights["original_assets_only"]) is not bool:
        raise ValueError("original_assets_only is true or false")
    return {
        "title": " ".join(read_text(value["title"], "Title", 80).split()),
        "form": value["form"],
        "hook": read_text(value["hook"], "Hook", 200),
        "description": read_text(value["description"], "Description", 1200),
        "mechanism_ids": ids,
        "audience": read_text(value["audience"], "Audience", 300),
        "what_is_new": read_text(value["what_is_new"], "What is new", 600),
        "first_test": read_text(value["first_test"], "First test", 600),
        "prior_art": prior_art(value["prior_art"], 1, today),
        "rights": {"names_checked": read_text(rights["names_checked"], "Names checked", 400),
                   "original_assets_only": rights["original_assets_only"],
                   "notes": read_text(rights["notes"], "Rights notes", 600)},
    }


def write_handoff(path, value):
    """Writes the skeptic's copy of the stored concepts. Refuses links, so the agent cannot redirect the write."""
    data = json.dumps(value, ensure_ascii=True, indent=2).encode("ascii")
    if len(data) > MAX_HANDOFF_BYTES:
        raise ValueError("The concepts handoff exceeds 256 KiB")
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    except OSError:
        raise ValueError("Could not write the skeptic's concepts file") from None
    with os.fdopen(fd, "wb") as handle:
        handle.write(data)


def handoff(db, round_id):
    names = {item["mechanism_id"]: item for item in library(db)}
    concepts = []
    for row in db.execute("SELECT id, document FROM concepts WHERE round_id = ? ORDER BY id", (round_id,)):
        concept = json.loads(row["document"])
        concepts.append({"concept_id": row["id"], **concept, "mechanisms": [
            {"mechanism_id": key, "name": names[key]["name"], "summary": names[key]["summary"]}
            for key in concept["mechanism_ids"]]})
    return {"round_id": round_id, "concepts": concepts}


def import_concepts(db, round_id, value, handoff_path=None, today=None):
    """The inventor task's check. All or nothing: library additions and concepts land together."""
    run = get_round(db, round_id)
    today = (today or date.today()).isoformat()
    if not isinstance(value, dict) or set(value) != {"concepts", "library"} or not isinstance(
            value["concepts"], list) or not isinstance(value["library"], list):
        raise ValueError('The concepts file must be {"concepts": [...], "library": [...]}')
    if not 1 <= len(value["concepts"]) <= run["max_concepts"]:
        raise ValueError(f"Supply 1–{run['max_concepts']} concepts for this round")
    if len(value["library"]) > 5:
        raise ValueError("Add at most five library entries per round")
    additions = []
    for number, item in enumerate(value["library"], 1):
        try:
            additions.append(normalize_mechanism(item))
        except ValueError as error:
            raise ValueError(f"Library entry {number}: {error}") from None
    key = document_id(value)
    if run["import_key"] is not None:
        if run["import_key"] != key:
            raise ValueError("This round already imported a different concepts file")
        result = handoff(db, round_id)
        if handoff_path:
            write_handoff(handoff_path, result)
        return {"round_id": round_id, "replay": True, "concepts": len(result["concepts"])}
    with db:
        db.execute("BEGIN IMMEDIATE")
        added = 0
        for item in additions:
            added += insert_mechanism(db, item, f"inventor {round_id}")
        known = {row[0] for row in db.execute("SELECT id FROM mechanisms")}
        concepts = []
        for number, item in enumerate(value["concepts"], 1):
            try:
                concepts.append(normalize_concept(item, known, today))
            except ValueError as error:
                raise ValueError(f"Concept {number}: {error}") from None
        stored, repeats = 0, 0
        for number, concept in enumerate(concepts, 1):
            title_key = " ".join(normalized_words(concept["title"]))
            if db.execute("SELECT 1 FROM concepts WHERE title_key = ?", (title_key,)).fetchone():
                repeats += 1
                continue
            db.execute("INSERT INTO concepts VALUES (?, ?, ?, ?)", (f"{round_id}-{number}", round_id, title_key,
                                                                     json.dumps(concept, sort_keys=True)))
            stored += 1
        if not stored:
            raise ValueError("Every concept repeats an earlier title")
        db.execute("UPDATE invention_rounds SET import_key = ? WHERE id = ?", (key, round_id))
    if handoff_path:
        write_handoff(handoff_path, handoff(db, round_id))
    return {"round_id": round_id, "replay": False, "concepts": stored, "repeated_titles": repeats,
            "library_entries": len(additions), "observations_added": added, "library_size": len(known)}


def normalize_review(value, today):
    require_fields(value, {
        "concept_id", "verdict", "counterargument", "falsification_test", "test_cost_sek_minor", "prior_art",
        "rights_risk", "rights_notes", "ethics", "scores", "owner_minutes_per_week", "downside_sek_minor",
    }, "Skeptic review")
    if value["verdict"] not in ("advance", "reject"):
        raise ValueError("Verdict is advance or reject")
    if value["rights_risk"] not in RIGHTS_RISK:
        raise ValueError("Rights risk is low, medium or high")
    ethics = value["ethics"]
    require_fields(ethics, {"dark_patterns", "user_content", "moderation_plan"}, "Ethics")
    if type(ethics["dark_patterns"]) is not bool or type(ethics["user_content"]) is not bool:
        raise ValueError("dark_patterns and user_content are true or false")
    plan = ethics["moderation_plan"]
    require_fields(value["scores"], set(CRITERIA), "Scores")
    return {
        "concept_id": value["concept_id"], "verdict": value["verdict"],
        "counterargument": read_text(value["counterargument"], "Counterargument", 1600),
        "falsification_test": read_text(value["falsification_test"], "Falsification test", 1600),
        "test_cost_sek_minor": integer(value["test_cost_sek_minor"], "Test cost", 0, MAX_MINOR),
        "prior_art": prior_art(value["prior_art"], 0, today),
        "rights_risk": value["rights_risk"], "rights_notes": read_text(value["rights_notes"], "Rights notes", 600),
        "ethics": {"dark_patterns": ethics["dark_patterns"], "user_content": ethics["user_content"],
                   "moderation_plan": None if plan is None else read_text(plan, "Moderation plan", 600)},
        "scores": {name: integer(value["scores"][name], name, 0, 5) for name in CRITERIA},
        "owner_minutes_per_week": integer(value["owner_minutes_per_week"], "Weekly owner minutes", 0, 7 * 24 * 60),
        "downside_sek_minor": integer(value["downside_sek_minor"], "Downside", 0, MAX_MINOR),
    }


def import_reviews(db, round_id, value, today=None):
    """The skeptic task's check. Every concept of the round gets exactly one review."""
    get_round(db, round_id)
    today = (today or date.today()).isoformat()
    if not isinstance(value, dict) or set(value) != {"reviews"} or not isinstance(value["reviews"], list):
        raise ValueError('The reviews file must be {"reviews": [...]}')
    expected = [row[0] for row in db.execute("SELECT id FROM concepts WHERE round_id = ? ORDER BY id", (round_id,))]
    if not expected:
        raise ValueError("This round has no concepts to review")
    reviews = []
    for number, item in enumerate(value["reviews"], 1):
        try:
            reviews.append(normalize_review(item, today))
        except ValueError as error:
            raise ValueError(f"Review {number}: {error}") from None
    if sorted(review["concept_id"] for review in reviews) != expected:
        raise ValueError("Review every concept of this round exactly once")
    with db:
        db.execute("BEGIN IMMEDIATE")
        for review in reviews:
            document = json.dumps(review, sort_keys=True)
            stored = db.execute("SELECT document FROM concept_reviews WHERE concept_id = ?",
                                (review["concept_id"],)).fetchone()
            if stored and stored["document"] != document:
                raise ValueError("This round already has different reviews")
            db.execute("INSERT INTO concept_reviews VALUES (?, ?) ON CONFLICT DO NOTHING",
                       (review["concept_id"], document))
    assessed = [assess(json.loads(row["concept"]), json.loads(row["review"])) for row in db.execute("""
        SELECT concept.document AS concept, review.document AS review FROM concepts AS concept
        JOIN concept_reviews AS review ON review.concept_id = concept.id WHERE concept.round_id = ?
    """, (round_id,))]
    return {"round_id": round_id, "reviews": len(reviews),
            "eligible": sum(not item["rejections"] for item in assessed),
            "rejected": sum(bool(item["rejections"]) for item in assessed)}


def assess(concept, review):
    """Deterministic gates and the moonshot score. Any rejection keeps the concept from the owner's list."""
    rejections = []
    if review["verdict"] == "reject":
        rejections.append("skeptic_rejected")
    if any(entry["similarity"] == "same" for entry in concept["prior_art"] + review["prior_art"]):
        rejections.append("copies_existing_product")
    if review["rights_risk"] == "high" or not concept["rights"]["original_assets_only"]:
        rejections.append("rights_risk")
    if review["ethics"]["dark_patterns"]:
        rejections.append("dark_patterns")
    if review["ethics"]["user_content"] and review["ethics"]["moderation_plan"] is None:
        rejections.append("user_content_without_moderation")
    if review["downside_sek_minor"] > SPEND_CAP_SEK_MINOR or review["test_cost_sek_minor"] > SPEND_CAP_SEK_MINOR:
        rejections.append("exceeds_spend_cap")
    if review["owner_minutes_per_week"] >= OWNER_TIME_TARGET_MINUTES:
        rejections.append("owner_time")
    weights = WEIGHTS["moonshot"]
    return {
        "rejections": rejections,
        "score_out_of_100": sum(review["scores"][name] * weights[name] for name in CRITERIA) / 5,
        "close_prior_art": sum(entry["similarity"] == "close" for entry in concept["prior_art"] + review["prior_art"]),
    }


def proposals(db, limit=PROPOSAL_LIMIT):
    """The best undecided concepts that passed every gate, side by side, with the counts behind them."""
    names = {item["mechanism_id"]: item["name"] for item in library(db)}
    eligible, rejected, decided = [], 0, {"pursue": 0, "decline": 0}
    for row in db.execute("""
        SELECT concept.id, concept.round_id, concept.document AS concept, review.document AS review,
            decision.decision
        FROM concepts AS concept JOIN concept_reviews AS review ON review.concept_id = concept.id
        LEFT JOIN concept_decisions AS decision ON decision.concept_id = concept.id
    """):
        concept, review = json.loads(row["concept"]), json.loads(row["review"])
        assessment = assess(concept, review)
        if assessment["rejections"]:
            rejected += 1
            continue
        if row["decision"]:
            decided[row["decision"]] += 1
            continue
        prior = concept["prior_art"] + review["prior_art"]
        eligible.append({
            "concept_id": row["id"], "round_id": row["round_id"], "title": concept["title"], "form": concept["form"],
            "hook": concept["hook"], "description": concept["description"],
            "mechanisms": [names[key] for key in concept["mechanism_ids"]],
            "audience": concept["audience"], "what_is_new": concept["what_is_new"],
            "first_test": concept["first_test"],
            "prior_art": [{"title": entry["title"], "url": entry["url"], "similarity": entry["similarity"],
                           "difference": entry["difference"]} for entry in prior],
            "rights_risk": review["rights_risk"], "rights_notes": review["rights_notes"],
            "counterargument": review["counterargument"], "falsification_test": review["falsification_test"],
            "owner_minutes_per_week": review["owner_minutes_per_week"],
            "score_out_of_100": assessment["score_out_of_100"], "scores": review["scores"],
            "close_prior_art": assessment["close_prior_art"],
        })
    eligible.sort(key=lambda item: (-item["score_out_of_100"], item["close_prior_art"], item["concept_id"]))
    return {"pending": len(eligible), "rejected": rejected, "pursued": decided["pursue"],
            "declined": decided["decline"], "items": eligible[:limit]}


def decide(db, value, today=None):
    require_fields(value, {"concept_id", "decision"}, "Decision")
    concept_id, decision = value["concept_id"], value["decision"]
    if not isinstance(concept_id, str) or not CONCEPT_ID.fullmatch(concept_id) or decision not in DECISIONS:
        raise ValueError("Unknown proposal")
    today = (today or date.today()).isoformat()
    with db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("""
            SELECT concept.document AS concept, review.document AS review FROM concepts AS concept
            JOIN concept_reviews AS review ON review.concept_id = concept.id WHERE concept.id = ?
        """, (concept_id,)).fetchone()
        if not row or assess(json.loads(row["concept"]), json.loads(row["review"]))["rejections"]:
            raise ValueError("Unknown proposal")
        stored = db.execute("SELECT decision FROM concept_decisions WHERE concept_id = ?", (concept_id,)).fetchone()
        if stored and stored["decision"] != decision:
            raise ValueError("This proposal already has a different decision")
        db.execute("INSERT INTO concept_decisions VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
                   (concept_id, decision, today))
    return {"concept_id": concept_id, "decision": decision}


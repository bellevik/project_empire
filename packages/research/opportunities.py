"""Deterministic opportunity screening and evidence-linked reviews."""

import json
import re

from store import document_id, read_text, require_fields
from triage import normalized_words

POLICY_VERSION = 1
SPEND_CAP_SEK_MINOR = 0
OWNER_TIME_TARGET_MINUTES = 30
MAX_MINOR = 10**12
SLUG = re.compile(r"[a-z0-9][a-z0-9_-]{0,62}")
CLAIM_ID = re.compile(r"[a-f0-9]{64}")
GATES = ("lawful_compliant", "affordable_downside", "feasible_distribution", "owner_burden", "privacy_security")
SCENARIOS = ("low", "base", "high")
CRITERIA = (
    "demand_evidence", "repeatability", "automation", "margin", "speed",
    "scalability", "differentiation", "distribution", "owner_time", "upside",
)
WEIGHTS = {
    "foundation": dict(zip(CRITERIA, (20, 12, 12, 12, 10, 5, 4, 12, 10, 3))),
    "moonshot": dict(zip(CRITERIA, (13, 7, 9, 10, 5, 14, 13, 10, 7, 12))),
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS opportunities (
    id TEXT PRIMARY KEY NOT NULL,
    concept_key TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS opportunity_reviews (
    sequence INTEGER PRIMARY KEY,
    review_id TEXT NOT NULL UNIQUE,
    opportunity_id TEXT NOT NULL REFERENCES opportunities(id),
    policy_version INTEGER NOT NULL,
    document TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS opportunity_review_latest ON opportunity_reviews(opportunity_id, sequence DESC);
"""


def integer(value, label, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{label} must be an integer between {low} and {high}")
    return value


def claim_ids(values):
    if not isinstance(values, list) or len(values) > 6 or any(
        not isinstance(value, str) or not CLAIM_ID.fullmatch(value) for value in values
    ):
        raise ValueError("Supply at most six evidence claim IDs per assessment")
    return sorted(set(values))


def normalize_gate(value):
    require_fields(value, {"decision", "reason", "claim_ids"}, "Hard gate")
    if value["decision"] not in ("pass", "fail", "unknown"):
        raise ValueError("Hard gate decision must be pass, fail or unknown")
    return {
        "decision": value["decision"],
        "reason": read_text(value["reason"], "Gate reason", 1000),
        "claim_ids": claim_ids(value["claim_ids"]),
    }


def normalize_scenario(value):
    require_fields(value, {"monthly_profit_sek_minor", "assumptions", "claim_ids"}, "Forecast scenario")
    return {
        "monthly_profit_sek_minor": integer(value["monthly_profit_sek_minor"], "Monthly profit", -MAX_MINOR, MAX_MINOR),
        "assumptions": read_text(value["assumptions"], "Scenario assumptions", 1000),
        "claim_ids": claim_ids(value["claim_ids"]),
    }


def normalize_review(value):
    require_fields(value, {
        "opportunity_id", "review_id", "track", "concept", "proposer", "skeptic", "downside_sek_minor",
        "owner_minutes_per_week", "uncertainty", "evidence_quality", "gates", "scores", "forecast",
    }, "Opportunity review")
    for field in ("opportunity_id", "review_id"):
        if not isinstance(value[field], str) or not SLUG.fullmatch(value[field]):
            raise ValueError(f"{field} must be a lowercase identifier")
    if value["track"] not in ("foundation", "moonshot"):
        raise ValueError("Track must be foundation or moonshot")
    concept, skeptic, quality = value["concept"], value["skeptic"], value["evidence_quality"]
    require_fields(concept, {"audience", "problem", "solution"}, "Concept")
    require_fields(skeptic, {"reviewer", "counterargument", "falsification_test", "test_cost_sek_minor"}, "Skeptic review")
    require_fields(quality, {"level", "reason"}, "Evidence quality")
    if quality["level"] not in ("low", "medium", "high"):
        raise ValueError("Evidence quality must be low, medium or high")
    proposer = read_text(value["proposer"], "Proposer", 100)
    reviewer = read_text(skeptic["reviewer"], "Skeptic reviewer", 100)
    if normalized_words(proposer) == normalized_words(reviewer):
        raise ValueError("The skeptic must be separate from the proposer")
    require_fields(value["scores"], set(CRITERIA), "Scores")
    require_fields(value["gates"], set(GATES), "Hard gates")
    require_fields(value["forecast"], set(SCENARIOS), "Forecast scenarios")
    forecast = {name: normalize_scenario(value["forecast"][name]) for name in SCENARIOS}
    monthly_values = [scenario["monthly_profit_sek_minor"] for scenario in forecast.values()]
    if monthly_values != sorted(monthly_values):
        raise ValueError("Forecast profits must be ordered low, base, high")
    return {
        **value,
        "concept": {key: read_text(text, key, 500) for key, text in concept.items()},
        "proposer": proposer,
        "skeptic": {
            "reviewer": reviewer,
            "counterargument": read_text(skeptic["counterargument"], "Strongest counterargument", 1600),
            "falsification_test": read_text(skeptic["falsification_test"], "Cheapest falsification test", 1600),
            "test_cost_sek_minor": integer(skeptic["test_cost_sek_minor"], "Test cost", 0, MAX_MINOR),
        },
        "downside_sek_minor": integer(value["downside_sek_minor"], "Downside", 0, MAX_MINOR),
        "owner_minutes_per_week": integer(value["owner_minutes_per_week"], "Weekly owner minutes", 0, 7 * 24 * 60),
        "uncertainty": read_text(value["uncertainty"], "Uncertainty", 1600),
        "evidence_quality": {"level": quality["level"], "reason": read_text(quality["reason"], "Evidence quality", 1000)},
        "gates": {name: normalize_gate(value["gates"][name]) for name in GATES},
        "scores": {name: integer(value["scores"][name], name, 0, 5) for name in CRITERIA},
        "forecast": forecast,
    }


def claim_support(db, review):
    ids = sorted({claim_id for group in ("gates", "forecast")
                  for item in review[group].values() for claim_id in item["claim_ids"]})
    if not ids:
        return {}
    placeholders = ", ".join("?" for _ in ids)
    rows = db.execute(f"""
        SELECT claim.id, CASE
            WHEN max(link.stance = 'contradicts') THEN 'contradicted'
            WHEN max(link.stance = 'supports' AND link.confidence IN ('medium', 'high')) THEN 'supported'
            ELSE 'limited' END AS status
        FROM evidence_claims AS claim LEFT JOIN evidence_links AS link ON link.claim_id = claim.id
        WHERE claim.id IN ({placeholders}) GROUP BY claim.id
    """, ids).fetchall()
    if len(rows) != len(ids):
        raise ValueError("Opportunity review references an unknown evidence claim")
    return {row["id"]: row["status"] for row in rows}


def assess(review, support):
    gates = {}
    for name in GATES:
        gate = review["gates"][name]
        decision = gate["decision"]
        reason = "reviewer_assessment"
        if name == "affordable_downside" and review["downside_sek_minor"] > SPEND_CAP_SEK_MINOR:
            decision, reason = "fail", "exceeds_spend_cap"
        elif decision == "pass" and (
            not gate["claim_ids"] or any(support[claim_id] != "supported" for claim_id in gate["claim_ids"])
        ):
            decision, reason = "unknown", "insufficient_or_disputed_evidence"
        gates[name] = {"decision": decision, "basis": reason}
    decisions = {gate["decision"] for gate in gates.values()}
    if "fail" in decisions:
        screening = "rejected"
    elif "unknown" in decisions:
        screening = "needs_review"
    else:
        screening = "eligible_for_proposal"
    forecast = {}
    for name in SCENARIOS:
        basis = review["forecast"][name]["claim_ids"]
        label = "evidence_backed_estimate" if basis and all(support[claim_id] == "supported" for claim_id in basis) else "unsupported"
        forecast[name] = {"label": label, **review["forecast"][name]}
    weights = WEIGHTS[review["track"]]
    return {
        "screening": screening,
        "gates": gates,
        "weighted_score_out_of_100": sum(review["scores"][name] * weights[name] for name in CRITERIA) / 5,
        "weights_percent": weights,
        "evidence_support": support,
        "within_owner_time_target": review["owner_minutes_per_week"] < OWNER_TIME_TARGET_MINUTES,
        "forecast": forecast,
    }


def record_review(db, value):
    review = normalize_review(value)
    opportunity_id, review_id = review["opportunity_id"], review["review_id"]
    key = document_id({field: normalized_words(text) for field, text in review["concept"].items()})
    document = json.dumps(review, sort_keys=True)
    with db:
        db.execute("BEGIN IMMEDIATE")
        stored = db.execute("SELECT document FROM opportunity_reviews WHERE review_id = ?", (review_id,)).fetchone()
        if stored and stored["document"] != document:
            raise ValueError("Review ID already has a different document")
        existing = db.execute("SELECT concept_key FROM opportunities WHERE id = ?", (opportunity_id,)).fetchone()
        if existing and existing["concept_key"] != key:
            raise ValueError("Opportunity ID already has a different concept")
        duplicate = db.execute("SELECT id FROM opportunities WHERE concept_key = ?", (key,)).fetchone()
        if duplicate and duplicate["id"] != opportunity_id:
            return {"status": "duplicate_concept", "existing_opportunity_id": duplicate["id"]}
        support = claim_support(db, review)
        db.execute("INSERT INTO opportunities VALUES (?, ?) ON CONFLICT DO NOTHING", (opportunity_id, key))
        db.execute(
            "INSERT INTO opportunity_reviews (review_id, opportunity_id, policy_version, document) "
            "VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING", (review_id, opportunity_id, POLICY_VERSION, document),
        )
    return {"policy_version": POLICY_VERSION, "review": review, "assessment": assess(review, support)}


def show_review(db, opportunity_id, review_id=None):
    row = db.execute("""
        SELECT policy_version, document FROM opportunity_reviews
        WHERE opportunity_id = ? AND (? IS NULL OR review_id = ?)
        ORDER BY sequence DESC LIMIT 1
    """, (opportunity_id, review_id, review_id)).fetchone()
    if not row:
        raise ValueError("Unknown opportunity review")
    if row["policy_version"] != POLICY_VERSION:
        raise ValueError("Unsupported opportunity review policy version")
    review = json.loads(row["document"])
    return {"policy_version": row["policy_version"], "review": review, "assessment": assess(review, claim_support(db, review))}

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from opportunities import CRITERIA, GATES, SCHEMA, WEIGHTS, record_review, show_review
from store import open_store, record_evidence
from test_store import sample


def synthetic_review(claim_id):
    return {
        "opportunity_id": "synthetic-toolkit",
        "review_id": "initial-review",
        "track": "foundation",
        "concept": {"audience": "Independent shops", "problem": "Stock checks", "solution": "A desk toolkit"},
        "proposer": "Synthetic proposer",
        "skeptic": {
            "reviewer": "Synthetic reviewer",
            "counterargument": "Existing stock sheets might already solve the problem.",
            "falsification_test": "Review three synthetic inventory examples for a repeated gap.",
            "test_cost_sek_minor": 0,
        },
        "downside_sek_minor": 0,
        "owner_minutes_per_week": 12,
        "uncertainty": "The example has no measured conversion data.",
        "evidence_quality": {"level": "low", "reason": "Synthetic example with one source."},
        "gates": {gate: {"decision": "pass", "reason": "Synthetic operator assessment.", "claim_ids": [claim_id]}
                  for gate in GATES},
        "scores": dict.fromkeys(CRITERIA, 5),
        "forecast": {
            "low": {"monthly_profit_sek_minor": -100, "assumptions": "Hypothetical loss.", "claim_ids": []},
            "base": {"monthly_profit_sek_minor": 0, "assumptions": "Hypothetical break-even.", "claim_ids": [claim_id]},
            "high": {"monthly_profit_sek_minor": 100, "assumptions": "Hypothetical sales.", "claim_ids": []},
        },
    }


class OpportunityReviewTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "research.sqlite3"
        self.db = open_store(self.path)
        self.addCleanup(self.db.close)
        self.db.executescript(SCHEMA)
        self.claim_id = record_evidence(self.db, sample())["claim_id"]
        self.review = synthetic_review(self.claim_id)

    def test_failed_gate_and_unaffordable_downside_cannot_be_ranked_past(self):
        self.review["gates"]["privacy_security"]["decision"] = "fail"
        self.review["downside_sek_minor"] = 1
        result = record_review(self.db, self.review)["assessment"]
        self.assertEqual(result["weighted_score_out_of_100"], 100)
        self.assertEqual(result["screening"], "rejected")
        self.assertEqual(result["gates"]["privacy_security"]["decision"], "fail")
        self.assertEqual(result["gates"]["affordable_downside"]["basis"], "exceeds_spend_cap")

    def test_disputed_evidence_reopens_screening_and_forecasts_keep_labels(self):
        saved = record_review(self.db, self.review)
        self.assertEqual(saved, record_review(self.db, self.review))
        initial = saved["assessment"]
        self.assertEqual(initial["screening"], "eligible_for_proposal")
        self.assertEqual(initial["forecast"]["low"]["label"], "unsupported")
        self.assertEqual(initial["forecast"]["base"]["label"], "evidence_backed_estimate")
        self.assertEqual(initial["forecast"]["high"]["label"], "unsupported")

        conflicting = {**sample(text="The synthetic source reports different inventory."), "stance": "contradicts"}
        record_evidence(self.db, conflicting)
        current = show_review(self.db, self.review["opportunity_id"])
        self.assertEqual(current["review"], saved["review"])
        self.assertEqual(current["assessment"]["screening"], "needs_review")
        self.assertEqual(current["assessment"]["forecast"]["base"]["label"], "unsupported")
        self.assertEqual(current["assessment"]["evidence_support"][self.claim_id], "contradicted")

    def test_duplicates_and_immutable_reviews(self):
        record_review(self.db, self.review)
        duplicate = {
            **self.review, "opportunity_id": "another-name", "review_id": "new-review", "track": "moonshot",
            "concept": {**self.review["concept"], "audience": "  INDEPENDENT   SHOPS "},
        }

        def submit(_index):
            with closing(open_store(self.path)) as db:
                return record_review(db, duplicate)

        with ThreadPoolExecutor(max_workers=3) as executor:
            receipts = list(executor.map(submit, range(3)))
        self.assertEqual(receipts, [{
            "status": "duplicate_concept", "existing_opportunity_id": self.review["opportunity_id"],
        }] * 3)
        with self.assertRaisesRegex(ValueError, "different document"):
            record_review(self.db, {**self.review, "uncertainty": "Changed."})
        updated = {**self.review, "review_id": "second-review", "uncertainty": "Updated assumption."}
        record_review(self.db, updated)
        self.assertEqual(show_review(self.db, self.review["opportunity_id"])["review"], updated)
        previous = show_review(self.db, self.review["opportunity_id"], self.review["review_id"])
        self.assertEqual(previous["review"], self.review)

    def test_scoring_weights_and_independent_skeptic(self):
        for weights in WEIGHTS.values():
            self.assertEqual(sum(weights.values()), 100)
        scoring = {**self.review, "scores": {**dict.fromkeys(CRITERIA, 0), "upside": 5}}
        self.assertEqual(record_review(self.db, scoring)["assessment"]["weighted_score_out_of_100"], 3)
        moonshot = {**scoring, "review_id": "moonshot-review", "track": "moonshot"}
        self.assertEqual(record_review(self.db, moonshot)["assessment"]["weighted_score_out_of_100"], 12)
        with self.assertRaisesRegex(ValueError, "separate from the proposer"):
            record_review(self.db, {**self.review, "skeptic": {
                **self.review["skeptic"], "reviewer": " synthetic PROPOSER ",
            }})
        with self.assertRaisesRegex(ValueError, "Cheapest falsification test"):
            record_review(self.db, {**self.review, "skeptic": {**self.review["skeptic"], "falsification_test": ""}})

    def test_unknown_reference_does_not_create_opportunity_and_unproven_gates_block(self):
        bad_reference = {**self.review, "gates": {**self.review["gates"], "owner_burden": {
            "decision": "pass", "reason": "Owner work is bounded.", "claim_ids": ["f" * 64],
        }}}
        with self.assertRaisesRegex(ValueError, "unknown evidence claim"):
            record_review(self.db, bad_reference)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM opportunities").fetchone()[0], 0)
        bad_reference["gates"]["owner_burden"]["claim_ids"] = []
        result = record_review(self.db, bad_reference)["assessment"]
        self.assertEqual(result["screening"], "needs_review")
        self.assertEqual(result["gates"]["owner_burden"]["decision"], "unknown")

    def test_cli_writes_and_reads_review(self):
        command = [sys.executable, "-B", str(Path(__file__).with_name("cli.py")), "--db", str(self.path)]
        saved = subprocess.run([*command, "opportunity-review"], input=json.dumps(self.review), text=True,
                               capture_output=True, check=True)
        shown = subprocess.run([*command, "opportunity-show", self.review["opportunity_id"]], text=True,
                               capture_output=True, check=True)
        self.assertEqual(json.loads(saved.stdout), json.loads(shown.stdout))


if __name__ == "__main__":
    unittest.main()

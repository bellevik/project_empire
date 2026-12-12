"""Replay a reviewed research packet through the standalone research CLI."""

import argparse
import json
from pathlib import Path
import subprocess
import sys

CLI = Path(__file__).resolve().parents[2] / "packages/research/cli.py"


def call(db, *args, document=None):
    result = subprocess.run(
        [sys.executable, "-B", str(CLI), "--db", db, *args],
        input=json.dumps(document) if document is not None else None,
        capture_output=True, text=True, check=False,
    )
    if result.returncode:
        raise SystemExit(result.stderr.strip())
    return json.loads(result.stdout)


def replay(db, path):
    packet = json.loads(path.read_text())
    claims = {}
    for item in packet["evidence"]:
        key = item["key"]
        document = {field: item[field] for field in ("claim", "stance", "confidence")}
        document["source"] = {
            "kind": "summary", "terms_status": "unknown", "published_on": None,
            "retrieved_on": packet["retrieved_on"], **item["source"],
        }
        receipt = call(db, "record", document=document)
        if claims.setdefault(key, receipt["claim_id"]) != receipt["claim_id"]:
            raise SystemExit(f"Claim key reused for different claims: {key}")
        report = call(db, "claim", receipt["claim_id"])
        if receipt["observation_id"] not in {row["observation_id"] for row in report["evidence"]}:
            raise SystemExit(f"Missing observation for {key}")
    print(json.dumps({"packet": path.name, "claim_ids": claims}, sort_keys=True))
    for item in packet.get("reviews", []):
        review = item["review"]
        for group in ("gates", "forecast"):
            for entry in review[group].values():
                entry["claim_ids"] = [claims[key] for key in entry["claim_ids"]]
        result = call(db, "opportunity-review", document=review)
        stored = call(db, "opportunity-show", review["opportunity_id"], "--review-id", review["review_id"])
        if result != stored:
            raise SystemExit(f"Stored review differs for {review['review_id']}")
        assessment = stored["assessment"]
        actual = {
            "screening": assessment["screening"],
            "score": assessment["weighted_score_out_of_100"],
            "forecasts": [assessment["forecast"][key]["label"] for key in ("low", "base", "high")],
        }
        if actual != item["expected"]:
            raise SystemExit(f"{review['review_id']}: expected {item['expected']}, got {actual}")
        print(json.dumps({"review_id": review["review_id"], **actual}, sort_keys=True))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", required=True)
    parser.add_argument("packets", type=Path, nargs="+")
    args = parser.parse_args()
    for packet_path in args.packets:
        replay(args.db, packet_path)

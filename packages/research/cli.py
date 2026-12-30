"""Operator entry point for the local research database."""

import argparse
from contextlib import closing
import json
import sqlite3
import sys

from collect import import_packets, read_packets_file
from opportunities import SCHEMA as OPPORTUNITY_SCHEMA, record_review, show_review
from store import claim_report, open_store, record_evidence
from triage import (
    SCHEMA as TRIAGE_SCHEMA, create_run, enqueue, review_item, review_queue, reviewed_outcomes, run_report, triage_run,
)

MAX_INPUT_BYTES = 64 * 1024


def unique_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("JSON object has duplicate keys")
    return result


def unrecognized_constant(_value):
    raise ValueError("JSON numbers must be finite")


def read_input():
    raw = sys.stdin.buffer.read(MAX_INPUT_BYTES + 1)
    if len(raw) > MAX_INPUT_BYTES:
        raise ValueError("JSON input exceeds 64 KiB")
    try:
        return json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object, parse_constant=unrecognized_constant)
    except (UnicodeError, json.JSONDecodeError, RecursionError):
        raise ValueError("Expected one UTF-8 JSON document") from None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", default=".dev/research.sqlite3")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("record", help="record one JSON evidence observation from stdin")
    report = commands.add_parser("claim", help="show a claim and its evidence")
    report.add_argument("claim_id")
    commands.add_parser("run-create", help="create a bounded research run from JSON stdin")
    for name, description in (
        ("enqueue", "queue a zero-cost intake packet from JSON stdin"),
        ("triage", "triage the queued items"),
        ("run-show", "show all intake, decisions and filter reviews"),
        ("filter-review", "record a reviewer decision from JSON stdin"),
    ):
        commands.add_parser(name, help=description).add_argument("run_id")
    collect = commands.add_parser("collect-import", help="check and import a collection agent's packets file")
    collect.add_argument("run_id")
    collect.add_argument("--packets", required=True)
    commands.add_parser("outcomes", help="export reviewed items as verified gateway outcomes, without content")
    commands.add_parser("review-queue", help="list unreviewed triaged items for a blind review, without decisions")
    commands.add_parser("opportunity-review", help="record an opportunity review from JSON stdin")
    opportunity = commands.add_parser("opportunity-show", help="show current evidence and screening for a review")
    opportunity.add_argument("opportunity_id")
    opportunity.add_argument("--review-id")
    args = parser.parse_args()
    try:
        with closing(open_store(args.db)) as db:
            if args.command == "record":
                result = record_evidence(db, read_input())
            elif args.command == "claim":
                result = claim_report(db, args.claim_id)
            elif args.command in ("opportunity-review", "opportunity-show"):
                db.executescript(OPPORTUNITY_SCHEMA)
                if args.command == "opportunity-review":
                    result = record_review(db, read_input())
                else:
                    result = show_review(db, args.opportunity_id, args.review_id)
            else:
                db.executescript(TRIAGE_SCHEMA)
                if args.command == "run-create":
                    result = create_run(db, read_input())
                elif args.command == "enqueue":
                    result = enqueue(db, args.run_id, read_input())
                elif args.command == "triage":
                    result = triage_run(db, args.run_id)
                elif args.command == "filter-review":
                    result = review_item(db, args.run_id, read_input())
                elif args.command == "collect-import":
                    result = import_packets(db, args.run_id, read_packets_file(args.packets))
                elif args.command == "outcomes":
                    result = reviewed_outcomes(db)
                elif args.command == "review-queue":
                    result = review_queue(db)
                else:
                    result = run_report(db, args.run_id)
        print(json.dumps(result, ensure_ascii=True, indent=2))
    except ValueError as error:
        parser.exit(2, f"{error}\n")
    except (OSError, sqlite3.Error):
        parser.exit(1, "Could not read or write the local research store\n")


if __name__ == "__main__":
    main()

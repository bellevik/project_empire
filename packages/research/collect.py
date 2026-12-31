"""Import a scheduled collection agent's packets into a research run (P09-04).

The scheduler runs this as the collection task's deterministic check. The agent's file is untrusted: it is read
without following links, checked whole before anything is written, and only the evidence fields of each packet are
kept. Cost is fixed at 0 SEK here, not by the agent, and the run's topic terms and item cap were fixed before
collection. Sources already queued in an earlier run are skipped so the phone does not show the same page twice.
"""

from datetime import date
import json
import os
import stat

from store import normalize_evidence
from triage import enqueue, get_run, triage_run

MAX_FILE_BYTES = 256 * 1024


def unique_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("JSON object has duplicate keys")
    return result


def unrecognized_constant(_value):
    raise ValueError("JSON numbers must be finite")


def parse_json(raw):
    try:
        return json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object, parse_constant=unrecognized_constant)
    except (UnicodeError, json.JSONDecodeError, RecursionError):
        raise ValueError("Expected one UTF-8 JSON document") from None


def read_agent_file(path, label="packets"):
    """Reads an agent's output: a regular file, not a link, of at most 256 KiB."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | getattr(os, "O_NONBLOCK", 0))
    except OSError:
        raise ValueError(f"The agent left no readable {label} file") from None
    with os.fdopen(fd, "rb") as handle:
        if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
            raise ValueError(f"The {label} file must be a regular file")
        raw = handle.read(MAX_FILE_BYTES + 1)
    if len(raw) > MAX_FILE_BYTES:
        raise ValueError(f"The {label} file exceeds 256 KiB")
    return parse_json(raw)


def read_packets_file(path):
    return read_agent_file(path)


def import_packets(db, run_id, value, today=None):
    run = get_run(db, run_id)
    if not isinstance(value, dict) or set(value) != {"packets"} or not isinstance(value["packets"], list):
        raise ValueError('The packets file must be {"packets": [...]}')
    packets = value["packets"]
    if not 1 <= len(packets) <= run["max_items"]:
        raise ValueError(f"Supply 1–{run['max_items']} packets for this run")
    today = (today or date.today()).isoformat()
    evidence = []
    for number, packet in enumerate(packets, 1):
        try:
            item = normalize_evidence(packet)
        except ValueError as error:
            raise ValueError(f"Packet {number}: {error}") from None
        if item["source"]["retrieved_on"] > today:
            raise ValueError(f"Packet {number}: retrieval date is in the future")
        evidence.append(item)

    earlier = {
        json.loads(row["evidence"])["source"]["url"]
        for row in db.execute("SELECT evidence FROM research_queue WHERE run_id != ?", (run_id,))
    }
    enqueued, duplicates = 0, 0
    for item in evidence:
        if item["source"]["url"] in earlier:
            duplicates += 1
            continue
        enqueue(db, run_id, {"cost_sek_minor": 0, "evidence": item})
        enqueued += 1
    report = triage_run(db, run_id)
    states = [entry["state"] for entry in report["items"]]
    # Counts only: the check's output is not a place for untrusted page text.
    return {
        "run_id": run_id, "packets": len(packets), "enqueued": enqueued, "skipped_earlier_sources": duplicates,
        "items": len(states), "shortlisted": states.count("shortlisted"), "filtered": states.count("filtered"),
        "needs_review": states.count("needs_review"), "spent_sek_minor": report["spent_sek_minor"],
    }

"""Synthetic project adapter with a durable SQLite outbox."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sqlite3
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from uuid import uuid4


PROJECT = {
    "id": "synthetic-adapter",
    "name": "Synthetic adapter",
    "manifest": {
        "version": "1.0.0",
        "capabilities": ["heartbeats", "events"],
        "permitted_controls": [],
        "reporting_currency": "SEK",
        "health_interval_seconds": 60,
        "resource_limits": {"cpu_millicores": 250, "memory_bytes": 64 * 1024**2},
        "dashboard_fields": [{"key": "health", "label": "Health", "view": "card"}],
    },
}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def core_request(origin, token, path, body=None):
    target = urlsplit(origin)
    if (
        target.scheme != "http" or target.hostname != "127.0.0.1"
        or target.username is not None or target.password is not None
        or target.path not in ("", "/") or target.query or target.fragment
    ):
        raise ValueError("Use an IPv4 loopback Core origin")
    headers = {"Authorization": f"Bearer {token}"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    request = Request(origin.rstrip("/") + path, data=body, headers=headers)
    opener = build_opener(ProxyHandler({}), NoRedirect())
    with opener.open(request, timeout=5) as response:
        return response.status, json.load(response)


def register(origin, token):
    try:
        core_request(origin, token, "/v1/projects/register", json.dumps(PROJECT).encode())
    except HTTPError as error:
        if error.code != 409:
            raise
        with error:
            _, registered = core_request(origin, token, f"/v1/projects/{PROJECT['id']}")
        if any(registered.get(field) != value for field, value in PROJECT.items()):
            raise ValueError("The registered project differs from the synthetic manifest") from None


def record(db):
    now = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
    stamp = {"project_id": PROJECT["id"], "schema_version": 1, "occurred_at": now}
    heartbeat = {
        **stamp,
        "heartbeat_id": str(uuid4()),
        "health": "healthy",
        "last_successful_job_at": now,
        "next_scheduled_job_at": None,
        "resource_usage": {"cpu_millicores": 25, "memory_bytes": 1024**2},
        "stale_data": False,
    }
    event = {
        **stamp,
        "event_id": str(uuid4()),
        "type": "job.completed",
        "correlation_id": str(uuid4()),
        "payload": {"job_id": str(uuid4()), "result": "succeeded", "duration_ms": 35},
    }
    # Keep the original JSON and report IDs across retries and process restarts.
    with db:
        db.executemany(
            "INSERT INTO outbox (path, report_id, body) VALUES (?, ?, ?)",
            [
                ("/v1/heartbeats", heartbeat["heartbeat_id"], json.dumps(heartbeat).encode()),
                ("/v1/events", event["event_id"], json.dumps(event).encode()),
            ],
        )


def sync(db, origin, token):
    sent = 0
    while row := db.execute(
        "SELECT sequence, path, report_id, body FROM outbox ORDER BY sequence LIMIT 1"
    ).fetchone():
        sequence, path, report_id, body = row
        status, receipt = core_request(origin, token, path, body)
        expected = {200: "duplicate", 201: "accepted"}.get(status)
        if expected is None or receipt != {"report_id": report_id, "status": expected}:
            raise ValueError("Core did not acknowledge the queued report")
        with db:
            db.execute("DELETE FROM outbox WHERE sequence = ?", (sequence,))
        sent += 1
    return sent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["register", "record", "sync"])
    parser.add_argument("--origin", default="http://127.0.0.1:4310")
    parser.add_argument("--token-file", type=Path, default=Path(".dev/core-token"))
    parser.add_argument("--outbox", type=Path, default=Path(".dev/mock-adapter.sqlite3"))
    args = parser.parse_args()
    try:
        if args.command != "record":
            token = args.token_file.read_text().strip()
            if not re.fullmatch(r"[a-f0-9]{64}", token):
                raise ValueError("Use a valid local Core token file")
        if args.command == "register":
            register(args.origin, token)
            print("Synthetic adapter registered")
            return 0
        args.outbox.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(args.outbox)) as db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS outbox ("
                "sequence INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL, "
                "report_id TEXT NOT NULL, body BLOB NOT NULL)"
            )
            if args.command == "record":
                record(db)
                print("Queued a synthetic heartbeat and event")
            else:
                print(f"Acknowledged {sync(db, args.origin, token)} queued reports")
        return 0
    except HTTPError as error:
        with error:
            print(f"Core returned HTTP {error.code}. Queued reports are retained.", file=sys.stderr)
    except (URLError, TimeoutError, ConnectionError):
        print("Core is unreachable. Queued reports are retained.", file=sys.stderr)
    except (OSError, sqlite3.Error, ValueError) as error:
        print(f"Adapter stopped: {error}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())

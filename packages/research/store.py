"""Local SQLite storage for source observations and claims."""

from datetime import date
import hashlib
import json
from pathlib import Path
import re
import sqlite3
from urllib.parse import urlsplit, urlunsplit

SCHEMA = """
CREATE TABLE IF NOT EXISTS evidence_sources (
    url TEXT PRIMARY KEY NOT NULL
);
CREATE TABLE IF NOT EXISTS evidence_documents (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('excerpt', 'summary')),
    text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS evidence_observations (
    id TEXT PRIMARY KEY NOT NULL,
    url TEXT NOT NULL REFERENCES evidence_sources(url),
    document_id TEXT NOT NULL REFERENCES evidence_documents(id),
    title TEXT NOT NULL,
    retrieved_on TEXT NOT NULL,
    published_on TEXT,
    terms_status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS evidence_claims (
    id TEXT PRIMARY KEY NOT NULL,
    text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS evidence_links (
    claim_id TEXT NOT NULL REFERENCES evidence_claims(id),
    observation_id TEXT NOT NULL REFERENCES evidence_observations(id),
    stance TEXT NOT NULL CHECK (stance IN ('supports', 'contradicts')),
    confidence TEXT NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
    PRIMARY KEY (claim_id, observation_id, stance, confidence)
);
"""

SOURCE_FIELDS = {
    "url", "title", "retrieved_on", "published_on", "terms_status", "kind", "text",
}
TERMS_STATUSES = ("permitted", "restricted", "unknown")


def open_store(path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    # Restrict the initial database file before SQLite creates any tables.
    path.touch(mode=0o600, exist_ok=True)
    db = sqlite3.connect(path)
    try:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        db.executescript(SCHEMA)
    except BaseException:
        db.close()
        raise
    return db


def document_id(value):
    canonical = json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(canonical.encode("ascii")).hexdigest()


def require_fields(value, fields, label):
    if not isinstance(value, dict) or set(value) != fields:
        raise ValueError(f"{label} must contain exactly: {', '.join(sorted(fields))}")


def read_text(value, label, maximum):
    if (not isinstance(value, str) or not value.strip() or len(value) > maximum
            or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]", value)):
        raise ValueError(f"{label} must be readable text of 1–{maximum} characters")
    return value.strip()


def read_date(value, label):
    if isinstance(value, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        try:
            return date.fromisoformat(value).isoformat()
        except ValueError:
            pass
    raise ValueError(f"{label} must be a YYYY-MM-DD date")


def canonical_url(value):
    url = read_text(value, "Source URL", 2048)
    if any(character.isspace() for character in url) or "\\" in url:
        raise ValueError("Invalid source URL")
    try:
        parsed = urlsplit(url)
        port = parsed.port
        host = parsed.hostname
    except ValueError:
        raise ValueError("Invalid source URL") from None
    if parsed.scheme not in ("https", "http") or not host or parsed.username is not None:
        raise ValueError("Use a public-source HTTP(S) URL without userinfo")
    host = f"[{host}]" if ":" in host else host
    if port is not None and (parsed.scheme, port) not in (("http", 80), ("https", 443)):
        host = f"{host}:{port}"
    # Preserve query parameters and path case because both can identify different publications.
    return urlunsplit((parsed.scheme, host, parsed.path or "/", parsed.query, ""))


def normalize_evidence(value):
    require_fields(value, {"source", "claim", "stance", "confidence"}, "Evidence")
    source = value["source"]
    require_fields(source, SOURCE_FIELDS, "Source")
    terms, kind = source["terms_status"], source["kind"]
    if terms not in TERMS_STATUSES or kind not in ("excerpt", "summary"):
        raise ValueError("Use a supported terms status and an excerpt or a summary")
    if kind == "excerpt" and terms != "permitted":
        raise ValueError("An excerpt requires permitted terms")
    published = source["published_on"]
    normalized = {
        "url": canonical_url(source["url"]),
        "title": read_text(source["title"], "Title", 300),
        "retrieved_on": read_date(source["retrieved_on"], "Retrieval date"),
        "published_on": None if published is None else read_date(published, "Publication date"),
        "terms_status": terms,
        "kind": kind,
        "text": read_text(source["text"], "Excerpt or summary", 4000),
    }
    if normalized["published_on"] and normalized["published_on"] > normalized["retrieved_on"]:
        raise ValueError("Publication date must be on or before retrieval date")
    stance, confidence = value["stance"], value["confidence"]
    if stance not in ("supports", "contradicts") or confidence not in ("low", "medium", "high"):
        raise ValueError("Use a supported stance and confidence")
    claim = " ".join(read_text(value["claim"], "Claim", 600).split())
    return {"source": normalized, "claim": claim, "stance": stance, "confidence": confidence}


def insert_evidence(db, evidence):
    """Insert normalized evidence inside the caller's transaction."""
    source = evidence["source"]
    content = document_id([source["kind"], source["text"]])
    observation = document_id(source)
    claim = document_id(evidence["claim"])
    db.execute("INSERT INTO evidence_sources VALUES (?) ON CONFLICT DO NOTHING", (source["url"],))
    db.execute("INSERT INTO evidence_documents VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
               (content, source["kind"], source["text"]))
    db.execute(
        "INSERT INTO evidence_observations VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
        (observation, source["url"], content, source["title"], source["retrieved_on"],
         source["published_on"], source["terms_status"]),
    )
    db.execute("INSERT INTO evidence_claims VALUES (?, ?) ON CONFLICT DO NOTHING", (claim, evidence["claim"]))
    db.execute("INSERT INTO evidence_links VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
               (claim, observation, evidence["stance"], evidence["confidence"]))
    return {"claim_id": claim, "observation_id": observation, "content_id": content}


def record_evidence(db, value):
    evidence = normalize_evidence(value)
    with db:
        return insert_evidence(db, evidence)


def claim_report(db, claim_id):
    claim = db.execute("SELECT id, text FROM evidence_claims WHERE id = ?", (claim_id,)).fetchone()
    if claim is None:
        raise ValueError("Unknown claim ID")
    evidence = [dict(row) for row in db.execute("""
        SELECT observation.id AS observation_id, document.id AS content_id, observation.url,
            observation.title, observation.published_on, observation.retrieved_on,
            observation.terms_status, document.kind, document.text, link.stance, link.confidence
        FROM evidence_links AS link
        JOIN evidence_observations AS observation ON observation.id = link.observation_id
        JOIN evidence_documents AS document ON document.id = observation.document_id
        WHERE link.claim_id = ?
        ORDER BY observation.url, observation.retrieved_on, observation.id, link.stance, link.confidence
    """, (claim_id,))]
    return {
        "claim_id": claim["id"],
        "claim": claim["text"],
        "has_contradiction": any(item["stance"] == "contradicts" for item in evidence),
        "evidence": evidence,
    }

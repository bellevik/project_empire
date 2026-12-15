"""Write a synthetic encrypted snapshot over SMB and restore from its readback."""

import argparse
from contextlib import closing, contextmanager
import getpass
import hashlib
import io
import json
import os
from pathlib import Path
import runpy
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from uuid import uuid4
import warnings
from zipfile import ZipFile

POSTGRES = Path("/opt/homebrew/opt/postgresql@17/bin")
OPENSSL = "/opt/homebrew/opt/openssl@3/bin/openssl"
NODE = ".dev/node-v24.24.0-darwin-arm64/bin/node"
SENTINEL = "nas-drill-source"
ARCHIVE_FILES = ("postgres.dump", "research.sqlite3", "manifest.json")
CORE = """
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { buildApp } from './packages/core/app.ts';
import { migrate } from './packages/core/migrate.ts';
import { processNextJob } from './packages/core/jobs.ts';

const config = JSON.parse(readFileSync(0, 'utf8'));
const [phase, id] = process.argv.slice(1);
const migrations = await migrate(config);
if (phase === 'restore') assert.deepEqual(migrations, []);
const pool = new Pool(config);
const token = randomBytes(32).toString('hex');
const app = buildApp(pool, token);
const headers = { authorization: 'Bearer ' + token };
try {
  assert.equal((await app.inject({ url: '/v1/health', headers })).statusCode, 200);
  const response = await app.inject({
    method: 'POST', url: '/v1/projects/register', headers,
    payload: { id, name: 'Synthetic NAS drill' },
  });
  assert.equal(response.statusCode, 201);
  assert.equal((await processNextJob(pool))?.status, 'succeeded');
  const { rows } = await pool.query(
    'SELECT p.id, a.action, j.status, e.type FROM empire_core.projects p ' +
    'JOIN empire_core.audit_events a ON a.project_id = p.id ' +
    'JOIN empire_core.jobs j ON j.audit_event_id = a.id ' +
    'JOIN empire_core.events e ON e.id = j.id WHERE p.id = $1', [id],
  );
  assert.deepEqual(rows, [{
    id, action: 'project.registered', status: 'succeeded', type: 'project.registered',
  }]);
} finally {
  await app.close();
}
"""


def run(args, *, data=None, env=None):
    result = subprocess.run(args, input=data, capture_output=True, timeout=40, env=env)
    if result.returncode:
        raise RuntimeError(f"{Path(args[0]).name} failed: {result.stderr.decode(errors='replace').strip()}")
    return result.stdout


@contextmanager
def cluster(directory, port):
    config = {"host": "127.0.0.1", "port": port, "user": "empire_drill",
              "database": "postgres", "password": secrets.token_hex(32)}
    data_dir = directory / "data"
    password_file = directory / "password"
    directory.mkdir()
    password_file.write_text(config["password"] + "\n")
    run([POSTGRES / "initdb", "-D", data_dir, "-U", config["user"],
         "--auth=scram-sha-256", f"--pwfile={password_file}", "--no-locale"])
    try:
        run([POSTGRES / "pg_ctl", "-D", data_dir, "-l", directory / "pg.log",
             "-o", f"-h 127.0.0.1 -p {port} -k ''", "-t", "8", "-w", "start"])
        yield config
    finally:
        if (data_dir / "postmaster.pid").exists():
            run([POSTGRES / "pg_ctl", "-D", data_dir, "-m", "fast", "-t", "8", "-w", "stop"])
        shutil.rmtree(directory)


def pg(config, command, *args, data=None):
    return run([POSTGRES / command, "-h", config["host"], "-p", str(config["port"]),
                "-U", config["user"], "-d", config["database"], "-w", *args],
               data=data, env={**os.environ, "PGPASSWORD": config["password"], "PGCONNECT_TIMEOUT": "3"})


def core(config, phase, project):
    run([NODE, "--input-type=module", "-e", CORE, phase, project],
        data=json.dumps(config).encode())


def audit_state(config):
    return pg(config, "psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-c", """
        SELECT row_to_json(r) FROM (
            SELECT p.id, p.name, a.id AS audit_id, a.action, a.actor,
                   j.id AS job_id, j.status, e.type
            FROM empire_core.projects p
            JOIN empire_core.audit_events a ON a.project_id = p.id
            JOIN empire_core.jobs j ON j.audit_event_id = a.id
            JOIN empire_core.events e ON e.id = j.id
        ) r;
    """).strip()


def seed_research(directory):
    fixture = {
        "source": {"url": "https://nas-drill.example/fixture", "title": "Synthetic NAS fixture",
                   "retrieved_on": time.strftime("%Y-%m-%d", time.gmtime()), "published_on": None,
                   "terms_status": "unknown", "kind": "summary", "text": "Synthetic evidence."},
        "claim": "Synthetic recovery claim.", "stance": "supports", "confidence": "medium",
    }
    source = directory / "research-source.sqlite3"
    result = json.loads(run(["python3", "-B", "packages/research/cli.py", "--db", source, "record"],
                            data=json.dumps(fixture).encode()))
    with closing(sqlite3.connect(source)) as db, closing(sqlite3.connect(directory / "research.sqlite3")) as target:
        db.backup(target)
    source.unlink()
    return result["claim_id"]


def digest(data):
    return hashlib.sha256(data).hexdigest()


def hidden_input(prompt):
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        return getpass.getpass(prompt)


def clipboard_field(field):
    prompt = f"In Apple Passwords, copy {field}. Return to Terminal and press Return without pasting. "
    while hidden_input(prompt):
        print("Terminal discarded the pasted text. Copy it in Passwords, then press Return only.",
              file=sys.stderr)
    return run(["/usr/bin/pbpaste", "-Prefer", "txt"])


def drill(transfer, *, recipient_cert=None, recovery_key=None, key_from_clipboard=False):
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="empire-nas-local-") as local:
        work = Path(local)
        cert = recipient_cert
        key = recovery_key
        if cert is None:
            key, cert = work / "drill.key", work / "drill.crt"
            run([OPENSSL, "req", "-new", "-x509", "-newkey", "rsa:2048", "-noenc", "-days", "1",
                 "-subj", "/CN=Empire disposable NAS drill", "-keyout", key, "-out", cert])
        encrypt = [OPENSSL, "cms", "-encrypt", "-aes-256-gcm", "-binary", "-outform", "DER", cert]
        claim = seed_research(work)

        with cluster(work / "source", 55433) as source:
            core(source, "source", SENTINEL)
            expected = json.loads(audit_state(source))
            assert expected["id"] == SENTINEL and expected["status"] == "succeeded"
            snapshot_time = time.time()
            backup_start = time.monotonic()
            dump = pg(source, "pg_dump", "--format=custom", "--no-owner", "--no-privileges")
            research_file = work / "research.sqlite3"
            research = research_file.read_bytes()
            research_file.unlink()
            manifest = json.dumps({
                "audit": expected, "claim_id": claim, "snapshot_utc": snapshot_time,
                "postgres_sha256": digest(dump), "research_sha256": digest(research),
            }).encode()
            with io.BytesIO() as buffer:
                with ZipFile(buffer, "w") as archive:
                    for name, payload in zip(ARCHIVE_FILES, (dump, research, manifest), strict=True):
                        archive.writestr(name, payload)
                ciphertext = run(encrypt, data=buffer.getvalue())
            identity = digest(ciphertext)
            size = len(ciphertext)
            del dump, research, manifest, payload, expected, claim

        print("Source cluster stopped. Writing encrypted data to the NAS.", file=sys.stderr, flush=True)
        outgoing = work / "outgoing.cms"
        outgoing.write_bytes(ciphertext)
        del ciphertext
        remote = f"empire-synthetic-drill-{uuid4().hex}.cms"
        cleanup_needed = True
        try:
            try:
                transfer(f"put {outgoing.name} {remote}", directory=work)
            except ConnectionError:
                cleanup_needed = False
                raise
            outgoing.unlink()
            backup_seconds = time.monotonic() - backup_start

            loss_utc = time.time()
            recovery_started = time.monotonic()
            transfer(f"get {remote} incoming.cms", directory=work)
        finally:
            if cleanup_needed:
                failed = sys.exc_info()[0] is not None
                try:
                    transfer(f"del {remote}", directory=work)
                except (OSError, RuntimeError, subprocess.SubprocessError) as error:
                    if not failed:
                        raise
                    print(f"Test object cleanup still needs verification: {error}", file=sys.stderr)
        blob = (work / "incoming.cms").read_bytes()
        assert digest(blob) == identity
        if recipient_cert is not None:
            if key_from_clipboard:
                pem = clipboard_field("the full encrypted key from Notes").strip().splitlines()
                if (pem[:1] != [b"-----BEGIN ENCRYPTED PRIVATE KEY-----"] or
                        pem[-1:] != [b"-----END ENCRYPTED PRIVATE KEY-----"]):
                    raise ValueError("The clipboard must contain the complete encrypted PEM from Notes.")
                key = work / "vault-copy.pem"
                key.write_bytes(b"\n".join(pem) + b"\n")
                del pem
            else:
                print("Retrieve the encrypted private key from its separate store, then press Return.",
                      file=sys.stderr, flush=True)
                input()
            info = key.lstat()
            if not key.is_file() or key.is_symlink() or info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise ValueError("The retrieved key must be an owner-only regular file.")
            with key.open("rb") as file:
                if file.readline(64).strip() != b"-----BEGIN ENCRYPTED PRIVATE KEY-----":
                    raise ValueError("The retrieved key must be an encrypted PEM private key.")
            if key_from_clipboard:
                passphrase = clipboard_field("the Password field").rstrip(b"\r\n")
            else:
                passphrase = hidden_input("Recovery passphrase: ").encode()
            if len(passphrase) < 16 or any(char in passphrase for char in (b"\x00", b"\r", b"\n")):
                raise ValueError("Copy the single-line passphrase from the Password field.")
            try:
                bundle = run([OPENSSL, "cms", "-decrypt", "-binary", "-inform", "DER", "-recip", cert,
                              "-inkey", key, "-in", work / "incoming.cms", "-passin", "stdin"],
                             data=passphrase + b"\n")
            except RuntimeError as error:
                raise ValueError("The recovery key or passphrase could not unlock the archive. Check that both came from the same entry.") from error
            finally:
                del passphrase
        else:
            bundle = run([OPENSSL, "cms", "-decrypt", "-binary", "-inform", "DER", "-recip", cert,
                          "-inkey", key], data=blob)
        readback_seconds = time.monotonic() - recovery_started
        with ZipFile(io.BytesIO(bundle)) as archive:
            assert tuple(archive.namelist()) == ARCHIVE_FILES
            dump, research, manifest_bytes = (archive.read(name) for name in ARCHIVE_FILES)
        manifest = json.loads(manifest_bytes)
        assert manifest["snapshot_utc"] == snapshot_time
        assert digest(dump) == manifest["postgres_sha256"]
        assert digest(research) == manifest["research_sha256"]

        research_file = work / "recovered.sqlite3"
        research_file.write_bytes(research)
        with closing(sqlite3.connect(research_file)) as db:
            assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        claim = json.loads(run(["python3", "-B", "packages/research/cli.py", "--db", research_file,
                                "claim", manifest["claim_id"]]))
        assert claim["claim"] == "Synthetic recovery claim."
        assert claim["evidence"][0]["stance"] == "supports"

        with cluster(work / "recovery", 55434) as target:
            empty = pg(target, "psql", "-XAt", "-v", "ON_ERROR_STOP=1",
                       "-c", "SELECT count(*) FROM pg_namespace WHERE nspname = 'empire_core'")
            assert empty.strip() == b"0"
            pg(target, "pg_restore", "--single-transaction", "--no-owner", "--no-privileges", data=dump)
            assert json.loads(audit_state(target)) == manifest["audit"]
            core(target, "restore", "nas-drill-recovery")
            rto = time.monotonic() - recovery_started

    return {
        "snapshot_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(snapshot_time)),
        "ciphertext_bytes": size,
        "backup_seconds": round(backup_seconds, 3),
        "readback_and_decrypt_seconds": round(readback_seconds, 3),
        "simulated_rpo_seconds": round(loss_utc - snapshot_time, 3),
        "simulated_rto_seconds": round(rto, 3),
    }


def main():
    if not __debug__:
        raise SystemExit("Run with Python assertions enabled.")
    smb = runpy.run_path("scripts/nas-smb.py")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--password-file", default=str(smb["DEFAULT_PASSWORD_FILE"]))
    parser.add_argument("--recipient-cert", type=Path, help="public certificate available to the backup job")
    key_source = parser.add_mutually_exclusive_group()
    key_source.add_argument("--recovery-key", type=Path, help="path for the private key retrieved during recovery")
    key_source.add_argument("--recovery-key-from-clipboard", action="store_true",
                            help="read the encrypted key and passphrase from the clipboard at separate prompts")
    parser.add_argument("host")
    parser.add_argument("share")
    parser.add_argument("account")
    args = parser.parse_args()
    if bool(args.recipient_cert) != bool(args.recovery_key or args.recovery_key_from_clipboard):
        parser.error("Provide --recipient-cert together with a recovery-key source.")
    if args.recipient_cert is not None and not sys.stdin.isatty():
        parser.error("Use a local terminal for the independent key retrieval drill.")
    recovery_key = args.recovery_key
    if recovery_key is not None:
        recovery_key = recovery_key.expanduser().absolute()
        if recovery_key.resolve().is_relative_to(Path.cwd().resolve()):
            parser.error("Retrieve the private key outside the repository.")
        if recovery_key.exists() or recovery_key.is_symlink():
            parser.error("Start with an unused path and retrieve the key when prompted.")
    recipient_cert = args.recipient_cert.expanduser().absolute() if args.recipient_cert else None
    password_file = smb["private_path"](args.password_file)

    def transfer(command, *, directory):
        return smb["smb_command"](args.host, args.share, args.account, password_file, command, directory=directory)

    try:
        transfer("volume", directory=None)
        print(json.dumps(drill(transfer, recipient_cert=recipient_cert, recovery_key=recovery_key,
                               key_from_clipboard=args.recovery_key_from_clipboard)))
    except ConnectionError as error:
        parser.exit(1, f"{error}\nCheck the NAS connection from this Terminal before retrying.\n")
    except (ValueError, getpass.GetPassWarning) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()

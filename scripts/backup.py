"""Scheduled encrypted backups of Empire to the NAS, and a measured restore test (P20-03).

One backup holds a consistent dump of the Core database, an online copy of the research store and the research
schedule, with a manifest of digests and row counts. It is zipped, encrypted to the recovery certificate whose
private key lives only in Apple Passwords, uploaded over SMB under a temporary name, renamed, read back and compared.
Old archives are pruned by the retention rule. Secrets are never backed up: the APNs key, the NAS password, the Core
operator token and the recovery key are re-created or rotated after a loss instead.

  python3 -B scripts/backup.py setup HOST SHARE ACCOUNT   # once; writes the private job configuration
  python3 -B scripts/backup.py check [OTHER_SHARE]        # write, read back and delete a test object
  python3 -B scripts/backup.py now                        # one backup
  python3 -B scripts/backup.py status                     # last result, age and archives on the NAS
  python3 -B scripts/backup.py install | uninstall        # the daily login job org.projectempire.backup
  python3 -B scripts/backup.py restore-test               # restore the newest archive and measure RPO and RTO
"""

import argparse
from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import re
import runpy
import sqlite3
import subprocess
import sys
import tempfile
import time
from zipfile import ZIP_DEFLATED, ZipFile

REPO = Path(__file__).resolve().parents[1]
SUPPORT = Path.home() / "Library/Application Support/Empire"
CONFIG = SUPPORT / "backup.json"
STATUS = SUPPORT / "backup-status.json"
EVIDENCE = SUPPORT / "evidence"
LOCK = SUPPORT / "backup.lock"
LOGS = Path.home() / "Library/Logs/Empire"
LABEL = "org.projectempire.backup"
PLIST = Path.home() / "Library/LaunchAgents" / f"{LABEL}.plist"
POSTGRES = Path("/opt/homebrew/opt/postgresql@17/bin")
OPENSSL = "/opt/homebrew/opt/openssl@3/bin/openssl"
NODE = REPO / ".dev/node-v24.24.0-darwin-arm64/bin/node"
SOURCE_DB = {"host": "127.0.0.1", "port": 55432, "user": "empire_dev", "database": "empire_dev"}
RESEARCH_DB = REPO / ".dev/research.sqlite3"
SCHEDULE = SUPPORT / "research-schedule.json"
RECIPIENT = SUPPORT / "replacement/backup-recipient.pem"
# The v2 recovery certificate verified in P01-03 on the synced Passwords entry.
RECIPIENT_SHA256 = "41:82:70:29:33:D6:D7:D8:5B:C3:CC:FC:CE:FB:78:F1:8F:4C:C3:CA:58:F0:2F:E5:D7:83:69:26:18:78:A6:55"
ARCHIVE = re.compile(r"empire-(\d{8}T\d{6}Z)\.cms")
PARTIAL = re.compile(r"empire-(\d{8}T\d{6}Z)\.cms\.partial")
COUNTED_TABLES = ("schema_migrations", "projects", "audit_events", "jobs", "events", "ledger_entries", "actions",
                  "action_decisions", "treasury_withdrawals", "scheduler_tasks")
DIRECTORY = re.compile(r"[A-Za-z0-9._-]{1,64}")


def utc_now():
    return datetime.now(timezone.utc)


def stamp(moment):
    return moment.strftime("%Y%m%dT%H%M%SZ")


def parse_stamp(value):
    return datetime.strptime(value, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def run(args, *, data=None, env=None, timeout=120):
    result = subprocess.run([str(arg) for arg in args], input=data, capture_output=True, timeout=timeout, env=env)
    if result.returncode:
        raise RuntimeError(f"{Path(str(args[0])).name} failed: {result.stderr.decode(errors='replace').strip()}")
    return result.stdout


def write_private(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600), "wb") as file:
        file.write(data)
    os.replace(temporary, path)


# ---- retention -------------------------------------------------------------------------------------------------

def to_delete(names, now, keep_daily, keep_monthly):
    """Archive names to prune: keep the newest overall, the newest of each of the last `keep_daily` days and the
    newest of each of the last `keep_monthly` months. Partial uploads older than a day are removed too."""
    archives = sorted(((parse_stamp(m.group(1)), name) for name in names if (m := ARCHIVE.fullmatch(name))),
                      reverse=True)
    keep = {archives[0][1]} if archives else set()
    days, months = set(), set()
    today = now.date()
    for moment, name in archives:
        day = moment.date()
        if (today - day).days < keep_daily and day not in days:
            days.add(day)
            keep.add(name)
        month = (moment.year, moment.month)
        age_months = (now.year - moment.year) * 12 + now.month - moment.month
        if age_months < keep_monthly and month not in months:
            months.add(month)
            keep.add(name)
    stale = [name for name in names if (m := PARTIAL.fullmatch(name)) and now - parse_stamp(m.group(1)) > timedelta(days=1)]
    return sorted(name for _, name in archives if name not in keep) + sorted(stale)


# ---- configuration and NAS -------------------------------------------------------------------------------------

def load_config():
    try:
        config = json.loads(CONFIG.read_text())
    except FileNotFoundError:
        raise SystemExit("No backup configuration yet. Run: ./backup.sh setup HOST SHARE ACCOUNT") from None
    expected = {"host", "share", "account", "directory", "keep_daily", "keep_monthly", "at"}
    if set(config) != expected:
        raise SystemExit(f"{CONFIG} must contain exactly: {', '.join(sorted(expected))}")
    return config


class Nas:
    """The backup directory on the NAS, through the checked SMB helper (password file, signing, SMB2+)."""

    def __init__(self, config):
        self.smb = runpy.run_path(str(REPO / "scripts/nas-smb.py"))
        self.config = config
        self.password = self.smb["private_path"](self.smb["DEFAULT_PASSWORD_FILE"])

    def command(self, command, *, directory=None, share=None):
        return self.smb["smb_command"](self.config["host"], share or self.config["share"], self.config["account"],
                                       self.password, command, directory=directory)

    def run(self, command, *, directory=None):
        return self.command(f'cd "{self.config["directory"]}"; {command}', directory=directory)

    def ensure_directory(self):
        try:
            self.run("ls")
        except RuntimeError as error:
            if not re.search(r"NT_STATUS_OBJECT_(NAME|PATH)_NOT_FOUND", str(error)):
                raise
            self.command(f'mkdir "{self.config["directory"]}"')

    def names(self):
        listing = self.run("ls")
        return [m.group(1) for line in listing.splitlines()
                if (m := re.match(r"\s+(empire-\S+\.cms(?:\.partial)?)\s", line))]


# ---- backup ----------------------------------------------------------------------------------------------------

def source_env():
    password = SOURCE_DB.get("password") or (REPO / ".dev/postgres-password").read_text().strip()
    return {**os.environ, "PGPASSWORD": password, "PGCONNECT_TIMEOUT": "5"}


def pg_source(command, *args):
    db = SOURCE_DB
    return run([POSTGRES / command, "-h", db["host"], "-p", db["port"], "-U", db["user"], "-d", db["database"], "-w",
                *args], env=source_env())


def table_counts(query):
    """Row counts for the tables that matter after a restore. `query` runs one SQL statement and returns text."""
    selects = " UNION ALL ".join(
        f"SELECT '{name}', (SELECT count(*) FROM empire_core.{name})" for name in COUNTED_TABLES)
    rows = query(f"SELECT json_object_agg(name, n) FROM ({selects}) AS t(name, n)")
    return json.loads(rows)


def research_counts(path):
    with closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as db:
        tables = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")]
        return {name: db.execute(f'SELECT count(*) FROM "{name}"').fetchone()[0] for name in tables}


def build_archive(work, revision):
    """Returns (zip bytes, manifest). The database counts come first, then the dump, so restored counts are at
    least the manifest's for append-only tables; the research copy is one consistent SQLite snapshot."""
    snapshot = utc_now()
    counts = table_counts(lambda sql: pg_source("psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-c", sql).decode().strip())
    dump = pg_source("pg_dump", "--format=custom", "--no-owner", "--no-privileges")
    research_copy = work / "research.sqlite3"
    with closing(sqlite3.connect(f"file:{RESEARCH_DB}?mode=ro", uri=True)) as source, \
            closing(sqlite3.connect(research_copy)) as target:
        source.backup(target)
    research = research_copy.read_bytes()
    files = {"postgres.dump": dump, "research.sqlite3": research}
    if SCHEDULE.exists():
        files["research-schedule.json"] = SCHEDULE.read_bytes()
    manifest = {
        "format": 1, "snapshot_utc": snapshot.isoformat(timespec="seconds"), "revision": revision,
        "postgres_counts": counts, "research_counts": research_counts(research_copy),
        "files": {name: {"bytes": len(data), "sha256": digest(data)} for name, data in files.items()},
        "recipient_sha256": RECIPIENT_SHA256,
    }
    buffer = io.BytesIO()
    with ZipFile(buffer, "w", ZIP_DEFLATED) as archive:
        for name, data in files.items():
            archive.writestr(name, data)
        archive.writestr("manifest.json", json.dumps(manifest, indent=2, sort_keys=True))
    return buffer.getvalue(), manifest


def check_recipient():
    if not RECIPIENT.is_file():
        raise SystemExit(f"The recovery certificate is missing: {RECIPIENT}")
    fingerprint = run([OPENSSL, "x509", "-in", RECIPIENT, "-noout", "-fingerprint", "-sha256"]).decode()
    if fingerprint.strip().split("=", 1)[-1] != RECIPIENT_SHA256:
        raise SystemExit("The recovery certificate is not the one verified in P01-03. Stop and check before backing up.")


def backup_now(nas, config, *, revision):
    check_recipient()
    started = time.monotonic()
    SUPPORT.mkdir(mode=0o700, parents=True, exist_ok=True)
    with open(LOCK, "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("Another backup is running.") from None
        old_umask = os.umask(0o077)
        try:
            with tempfile.TemporaryDirectory(prefix="empire-backup-") as scratch:
                work = Path(scratch)
                plain, manifest = build_archive(work, revision)
                ciphertext = run([OPENSSL, "cms", "-encrypt", "-aes-256-gcm", "-binary", "-outform", "DER", RECIPIENT],
                                 data=plain)
                del plain
                name = f"empire-{stamp(datetime.fromisoformat(manifest['snapshot_utc']))}.cms"
                (work / "out.cms").write_bytes(ciphertext)
                nas.ensure_directory()
                nas.run(f"put out.cms {name}.partial; rename {name}.partial {name}", directory=work)
                nas.run(f"get {name} back.cms", directory=work)
                if digest((work / "back.cms").read_bytes()) != digest(ciphertext):
                    raise RuntimeError("The NAS returned different bytes for the new archive")
                deleted = to_delete(nas.names(), utc_now(), config["keep_daily"], config["keep_monthly"])
                for old in deleted:
                    nas.run(f"del {old}")
                kept = len([n for n in nas.names() if ARCHIVE.fullmatch(n)])
        finally:
            os.umask(old_umask)
    result = {
        "result": "ok", "finished_utc": utc_now().isoformat(timespec="seconds"), "archive": name,
        "snapshot_utc": manifest["snapshot_utc"], "revision": revision, "ciphertext_bytes": len(ciphertext),
        "ciphertext_sha256": digest(ciphertext), "seconds": round(time.monotonic() - started, 1),
        "pruned": len(deleted), "archives_on_nas": kept,
    }
    write_private(STATUS, json.dumps(result, indent=2).encode())
    return result


def notify_failure(message):
    """A local notification in the signed-in session; the status file keeps the details."""
    write_private(STATUS, json.dumps({"result": "failed", "finished_utc": utc_now().isoformat(timespec="seconds"),
                                     "error": message[:500], "last_ok": last_ok()}, indent=2).encode())
    subprocess.run(["/usr/bin/osascript", "-e",
                    'display notification "Run ./backup.sh status for details." with title "Empire backup failed"'],
                   capture_output=True, timeout=10)


def last_ok():
    try:
        status = json.loads(STATUS.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return None
    if status.get("result") == "ok":
        return {key: status[key] for key in ("archive", "snapshot_utc")}
    return status.get("last_ok")


# ---- restore test ----------------------------------------------------------------------------------------------

RESTORE_CORE = """
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { buildApp } from './packages/core/app.ts';
import { migrate } from './packages/core/migrate.ts';

const config = JSON.parse(readFileSync(0, 'utf8'));
const applied = await migrate(config);
const pool = new Pool(config);
const token = randomBytes(32).toString('hex');
const app = buildApp(pool, token);
try {
  assert.equal((await app.inject({ url: '/v1/health', headers: { authorization: 'Bearer ' + token } })).statusCode, 200);
  console.log(JSON.stringify({ migrations_applied_after_restore: applied.length }));
} finally {
  await app.close();
}
"""


def unlock_with_passwords(work, ciphertext_path):
    """Decrypts with the encrypted key and passphrase copied from the Empire Backup Recovery entry."""
    drill = runpy.run_path(str(REPO / "tasks/verification/p01-03-nas.py"))
    pem = drill["clipboard_field"]("the full encrypted key from the Empire Backup Recovery note").strip().splitlines()
    if pem[:1] != [b"-----BEGIN ENCRYPTED PRIVATE KEY-----"] or pem[-1:] != [b"-----END ENCRYPTED PRIVATE KEY-----"]:
        raise SystemExit("The clipboard must contain the complete encrypted PEM from the Notes field.")
    key = work / "key.pem"
    key.write_bytes(b"\n".join(pem) + b"\n")
    passphrase = drill["clipboard_field"]("the Password field").rstrip(b"\r\n")
    try:
        return run([OPENSSL, "cms", "-decrypt", "-binary", "-inform", "DER", "-recip", RECIPIENT, "-inkey", key,
                    "-in", ciphertext_path, "-passin", "stdin"], data=passphrase + b"\n")
    except RuntimeError:
        raise SystemExit("The key or passphrase could not unlock the archive. Copy both from the same entry.") from None
    finally:
        del passphrase
        key.unlink()
        subprocess.run(["/usr/bin/pbcopy"], input=b"", check=False)


def restore_test(nas, unlock=unlock_with_passwords):
    """Simulates loss now: fetch the newest archive, unlock it with the key from Apple Passwords, restore it into a
    disposable PostgreSQL cluster and a new SQLite file, and check Core health against it. Nothing touches the
    live databases. Returns the evidence, including RPO (age of the newest archive) and RTO (until checks pass)."""
    drill = runpy.run_path(str(REPO / "tasks/verification/p01-03-nas.py"))
    loss = utc_now()
    started = time.monotonic()
    names = sorted(n for n in nas.names() if ARCHIVE.fullmatch(n))
    if not names:
        raise SystemExit("There is no archive on the NAS yet. Run ./backup.sh now first.")
    name = names[-1]
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="empire-restore-") as scratch:
        work = Path(scratch)
        nas.run(f"get {name} incoming.cms", directory=work)
        plain = unlock(work, work / "incoming.cms")
        with ZipFile(io.BytesIO(plain)) as archive:
            manifest = json.loads(archive.read("manifest.json"))
            files = {entry: archive.read(entry) for entry in manifest["files"]}
        for entry, meta in manifest["files"].items():
            if digest(files[entry]) != meta["sha256"]:
                raise RuntimeError(f"{entry} does not match the manifest")
        research = work / "research.sqlite3"
        research.write_bytes(files["research.sqlite3"])
        with closing(sqlite3.connect(research)) as db:
            if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise RuntimeError("The research store failed its integrity check")
        if research_counts(research) != manifest["research_counts"]:
            raise RuntimeError("The research store's row counts differ from the manifest")
        with drill["cluster"](work / "recovery", 55434) as target:
            drill["pg"](target, "pg_restore", "--single-transaction", "--no-owner", "--no-privileges",
                        data=files["postgres.dump"])
            restored = table_counts(lambda sql: drill["pg"](target, "psql", "-XAt", "-v", "ON_ERROR_STOP=1",
                                                            "-c", sql).decode().strip())
            expected = manifest["postgres_counts"]
            short = [table for table in COUNTED_TABLES if restored[table] < expected[table]]
            if short or restored["schema_migrations"] != expected["schema_migrations"]:
                raise RuntimeError(f"Restored tables are missing rows: {', '.join(short) or 'schema_migrations'}")
            core = json.loads(run([NODE, "--input-type=module", "-e", RESTORE_CORE], data=json.dumps(target).encode()))
        rto = time.monotonic() - started
    snapshot = datetime.fromisoformat(manifest["snapshot_utc"])
    return {
        "drill": "restore-test", "loss_declared_utc": loss.isoformat(timespec="seconds"), "archive": name,
        "archive_revision": manifest["revision"], "snapshot_utc": manifest["snapshot_utc"],
        "rpo_seconds": round((loss - snapshot).total_seconds()), "rto_seconds": round(rto, 1),
        "postgres_rows_restored": restored, "research_rows_restored": manifest["research_counts"], **core,
    }


def record_evidence(result):
    EVIDENCE.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = EVIDENCE / f"{result['drill']}-{stamp(utc_now())}.json"
    write_private(path, json.dumps(result, indent=2).encode())
    return path


# ---- schedule --------------------------------------------------------------------------------------------------

def install(config):
    hour, minute = (int(part) for part in config["at"].split(":"))
    LOGS.mkdir(parents=True, exist_ok=True)
    plist = {
        "Label": LABEL, "WorkingDirectory": str(REPO),
        "ProgramArguments": [sys.executable, "-B", str(REPO / "scripts/backup.py"), "now"],
        "StartCalendarInterval": {"Hour": hour, "Minute": minute},
        "StandardOutPath": str(LOGS / "backup.log"), "StandardErrorPath": str(LOGS / "backup.log"),
        "EnvironmentVariables": {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin"},
    }
    domain = f"gui/{os.getuid()}"
    subprocess.run(["/bin/launchctl", "bootout", f"{domain}/{LABEL}"], capture_output=True)
    PLIST.write_bytes(plistlib.dumps(plist))
    run(["/bin/launchctl", "bootstrap", domain, PLIST])
    return f"Installed {LABEL}: a backup runs every day at {config['at']} while you are signed in. Log: {LOGS / 'backup.log'}"


def uninstall():
    subprocess.run(["/bin/launchctl", "bootout", f"gui/{os.getuid()}/{LABEL}"], capture_output=True)
    PLIST.unlink(missing_ok=True)
    return f"Removed {LABEL}. No scheduled backups run."


def status(nas):
    lines = []
    try:
        state = json.loads(STATUS.read_text())
    except FileNotFoundError:
        state = None
    if not state:
        lines.append("Last backup: none yet.")
    elif state["result"] == "ok":
        age = utc_now() - datetime.fromisoformat(state["snapshot_utc"])
        hours = age.total_seconds() / 3600
        lines.append(f"Last backup: OK, {state['archive']}, {hours:.1f} hours old, {state['ciphertext_bytes']} bytes.")
        if hours > 26:
            lines.append("WARNING: the newest backup is more than 26 hours old.")
    else:
        lines.append(f"Last backup: FAILED at {state['finished_utc']}: {state['error']}")
        lines.append(f"Last good backup: {state.get('last_ok') or 'none'}")
    loaded = subprocess.run(["/bin/launchctl", "print", f"gui/{os.getuid()}/{LABEL}"], capture_output=True).returncode == 0
    lines.append(f"Daily job: {'installed' if loaded else 'not installed'}.")
    if nas:
        archives = sorted(n for n in nas.names() if ARCHIVE.fullmatch(n))
        lines.append(f"Archives on the NAS: {len(archives)}" + (f", newest {archives[-1]}." if archives else "."))
    return "\n".join(lines)


def check(nas, other_share):
    """Write, read back and delete a test object as the job's NAS account. With OTHER_SHARE, also confirm that
    the account is refused there, which shows its access is limited to the backup share."""
    nas.ensure_directory()
    with tempfile.TemporaryDirectory(prefix="empire-backup-check-") as scratch:
        work = Path(scratch)
        payload = os.urandom(4096)
        (work / "probe").write_bytes(payload)
        name = f"empire-check-{stamp(utc_now())}.tmp"
        nas.run(f"put probe {name}", directory=work)
        try:
            nas.run(f"get {name} back", directory=work)
            same = (work / "back").read_bytes() == payload
        finally:
            nas.run(f"del {name}")
    lines = [f"Backup directory: write, read back and delete {'OK' if same else 'FAILED (bytes differ)'}."]
    if other_share:
        try:
            nas.command("ls", share=other_share)
            lines.append(f"Other share '{other_share}': ACCESSIBLE. Restrict this NAS account to the backup share.")
        except RuntimeError as error:
            denied = re.search(r"NT_STATUS_(ACCESS_DENIED|BAD_NETWORK_NAME|LOGON_FAILURE)", str(error))
            lines.append(f"Other share '{other_share}': refused ({denied.group(0) if denied else 'error'}), as intended.")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    setup = commands.add_parser("setup", help="write the private job configuration")
    setup.add_argument("host")
    setup.add_argument("share")
    setup.add_argument("account")
    setup.add_argument("--directory", default="empire-backups")
    setup.add_argument("--keep-daily", type=int, default=14)
    setup.add_argument("--keep-monthly", type=int, default=12)
    setup.add_argument("--at", default="03:30", help="daily time, HH:MM local time")
    checker = commands.add_parser("check", help="test write access, and optionally that another share is refused")
    checker.add_argument("other_share", nargs="?")
    for name in ("now", "status", "install", "uninstall", "restore-test"):
        commands.add_parser(name)
    args = parser.parse_args()
    os.chdir(REPO)
    try:
        if args.command == "setup":
            if not DIRECTORY.fullmatch(args.directory) or not 1 <= args.keep_daily <= 90 or \
                    not 0 <= args.keep_monthly <= 60 or not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", args.at):
                parser.error("Use a simple directory name, 1-90 daily, 0-60 monthly and HH:MM.")
            config = {"host": args.host, "share": args.share, "account": args.account, "directory": args.directory,
                      "keep_daily": args.keep_daily, "keep_monthly": args.keep_monthly, "at": args.at}
            Nas(config).command("volume")
            write_private(CONFIG, json.dumps(config, indent=2).encode())
            print(f"Saved {CONFIG}. The NAS answered. Next: ./backup.sh check")
        elif args.command == "uninstall":
            print(uninstall())
        elif args.command == "status":
            config = CONFIG.exists() and load_config()
            print(status(Nas(config) if config else None))
        else:
            config = load_config()
            nas = Nas(config)
            if args.command == "check":
                print(check(nas, args.other_share))
            elif args.command == "install":
                print(install(config))
            elif args.command == "now":
                revision = run(["git", "-C", REPO, "rev-parse", "--short", "HEAD"]).decode().strip()
                try:
                    result = backup_now(nas, config, revision=revision)
                except (OSError, RuntimeError, subprocess.SubprocessError) as error:
                    notify_failure(str(error))
                    raise
                print(json.dumps(result))
            else:
                if not sys.stdin.isatty():
                    parser.error("Run the restore test in Terminal: it reads the key from Apple Passwords.")
                result = restore_test(nas)
                print(json.dumps(result, indent=2))
                print(f"Evidence saved to {record_evidence(result)}")
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        parser.exit(1, f"Backup failed: {error}\n")


if __name__ == "__main__":
    main()

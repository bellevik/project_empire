"""Backup and restore test with a disposable database, a disposable certificate and a local stand-in for the NAS.

Nothing here reads the live Core database, the owner's research store, the NAS or Apple Passwords.
"""

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import sqlite3
import subprocess
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[1]
backup = runpy.run_path(str(REPO / "scripts/backup.py"))
drill = runpy.run_path(str(REPO / "tasks/verification/p01-03-nas.py"))
OPENSSL = backup["OPENSSL"]


class LocalNas:
    """Interprets the SMB commands the backup sends, against a local folder."""

    def __init__(self, root):
        self.root = root
        self.commands = []

    def run(self, command, *, directory=None):
        self.commands.append(command)
        output = []
        for part in (piece.strip() for piece in command.split(";")):
            verb, *args = part.split()
            if verb == "put":
                shutil.copyfile(Path(directory) / args[0], self.root / args[1])
            elif verb == "get":
                shutil.copyfile(self.root / args[0], Path(directory) / args[1])
            elif verb == "rename":
                os.replace(self.root / args[0], self.root / args[1])
            elif verb == "del":
                (self.root / args[0]).unlink()
            elif verb == "ls":
                output += [f"  {path.name}      A  {path.stat().st_size}  Thu Dec 31 16:30:00 2026"
                           for path in sorted(self.root.iterdir())]
            else:
                raise AssertionError(f"unexpected SMB command {verb}")
        return "\n".join(output)

    def ensure_directory(self):
        self.root.mkdir(exist_ok=True)

    def names(self):
        return [m.group(1) for line in self.run("ls").splitlines()
                if (m := re.match(r"\s+(empire-\S+\.cms(?:\.partial)?)\s", line))]


def at(text):
    return datetime.strptime(text, "%Y-%m-%d").replace(tzinfo=timezone.utc)


class RetentionTest(unittest.TestCase):
    def test_keeps_newest_daily_and_monthly(self):
        names = [f"empire-202612{day:02d}T033000Z.cms" for day in range(1, 32)]
        names += ["empire-20261231T120000Z.cms", "empire-20261101T033000Z.cms", "empire-20261115T033000Z.cms",
                  "empire-20250101T033000Z.cms", "empire-20261230T033000Z.cms.partial", "notes.txt"]
        deleted = backup["to_delete"](names, at("2026-12-31").replace(hour=13), keep_daily=3, keep_monthly=2)
        kept = sorted(set(names) - set(deleted) - {"notes.txt"})
        # The newest of each of the last three days, the newest of December and of November.
        self.assertEqual(kept, ["empire-20261115T033000Z.cms", "empire-20261229T033000Z.cms",
                                "empire-20261230T033000Z.cms", "empire-20261231T120000Z.cms"])
        self.assertIn("empire-20261230T033000Z.cms.partial", deleted)
        self.assertNotIn("notes.txt", deleted)
        self.assertEqual(backup["to_delete"](["empire-20200101T000000Z.cms"], at("2026-12-31"), 1, 0), [])


class BackupRestoreTest(unittest.TestCase):
    def test_backup_then_restore_measures_rpo_and_rto(self):
        os.chdir(REPO)
        with tempfile.TemporaryDirectory(prefix="empire-backup-test-") as scratch:
            work = Path(scratch)
            key, cert = work / "test.key", work / "test.crt"
            subprocess.run([OPENSSL, "req", "-new", "-x509", "-newkey", "rsa:2048", "-noenc", "-days", "1",
                            "-subj", "/CN=Empire backup test", "-keyout", key, "-out", cert],
                           check=True, capture_output=True)
            fingerprint = subprocess.run([OPENSSL, "x509", "-in", cert, "-noout", "-fingerprint", "-sha256"],
                                         check=True, capture_output=True, text=True).stdout.strip().split("=")[1]
            research = work / "research.sqlite3"
            with sqlite3.connect(research) as db:
                db.execute("CREATE TABLE evidence_claims (id TEXT PRIMARY KEY, text TEXT)")
                db.execute("INSERT INTO evidence_claims VALUES ('a', 'Synthetic claim')")
            nas = LocalNas(work / "nas")
            with drill["cluster"](work / "source", 55435) as source:
                subprocess.run([str(backup["NODE"]), "--input-type=module", "-e", backup["RESTORE_CORE"]],
                               input=json.dumps(source).encode(), check=True, capture_output=True, cwd=REPO)
                globals_ = backup["backup_now"].__globals__
                saved = {name: globals_[name] for name in ("SOURCE_DB", "RESEARCH_DB", "SCHEDULE", "RECIPIENT",
                                                           "RECIPIENT_SHA256", "SUPPORT", "STATUS", "LOCK")}
                globals_.update(SOURCE_DB=source, RESEARCH_DB=research, SCHEDULE=work / "absent.json",
                                RECIPIENT=cert, RECIPIENT_SHA256=fingerprint, SUPPORT=work,
                                STATUS=work / "status.json", LOCK=work / "lock")
                try:
                    config = {"keep_daily": 14, "keep_monthly": 12}
                    first = backup["backup_now"](nas, config, revision="test")
                    self.assertEqual(first["result"], "ok")
                    self.assertEqual(first["archives_on_nas"], 1)
                    self.assertTrue(any(".partial; rename" in command for command in nas.commands))
                    self.assertEqual(json.loads((work / "status.json").read_text())["archive"], first["archive"])
                    self.assertEqual(oct((work / "status.json").stat().st_mode & 0o777), "0o600")
                    stored = (nas.root / first["archive"]).read_bytes()
                    self.assertNotIn(b"Synthetic claim", stored)

                    def unlock(_work, path):
                        return subprocess.run([OPENSSL, "cms", "-decrypt", "-binary", "-inform", "DER",
                                               "-recip", cert, "-inkey", key, "-in", path],
                                              check=True, capture_output=True).stdout

                    result = backup["restore_test"](nas, unlock)
                    self.assertEqual(result["archive"], first["archive"])
                    self.assertGreaterEqual(result["rpo_seconds"], 0)
                    self.assertGreater(result["rto_seconds"], 0)
                    self.assertEqual(result["migrations_applied_after_restore"], 0)
                    self.assertEqual(result["research_rows_restored"], {"evidence_claims": 1})
                    self.assertGreater(result["postgres_rows_restored"]["schema_migrations"], 20)

                    # A tampered archive fails authenticated decryption, before anything is restored.
                    (nas.root / first["archive"]).write_bytes(stored[:-10] + b"0123456789")
                    with self.assertRaises(subprocess.CalledProcessError):
                        backup["restore_test"](nas, unlock)

                    # The wrong certificate stops a backup before anything is written.
                    globals_["RECIPIENT_SHA256"] = "00"
                    with self.assertRaises(SystemExit):
                        backup["backup_now"](nas, config, revision="test")
                    self.assertEqual(len(nas.names()), 1)
                finally:
                    globals_.update(saved)


if __name__ == "__main__":
    unittest.main()

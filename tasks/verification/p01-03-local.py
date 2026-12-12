"""Rehearse encryption and restore with synthetic fixtures in the development cluster."""

import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import tempfile
import time
from uuid import uuid4

os.umask(0o077)
prefix = ["docker", "compose", "exec", "-T", "db"]
openssl = shutil.which("openssl")
node = shutil.which("node")
if not openssl or not node:
    raise SystemExit("OpenSSL 3 with CMS AES-GCM and the pinned Node version are required")
source = "empire_restore_src_" + uuid4().hex
target = "empire_restore_dst_" + uuid4().hex

def run(args, data=None, check=True):
    return subprocess.run(args, input=data, capture_output=True, check=check)

def pg(*args, data=None, check=True):
    return run([*prefix, *args], data, check)

def query(db, sql):
    return pg("psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-U", "empire_dev", "-d", db, "-c", sql).stdout.strip()

def seconds(since):
    return round(time.monotonic() - since, 3)

with tempfile.TemporaryDirectory(prefix="empire-g1-rehearsal-") as private:
    directory = Path(private)
    key, cert = directory / "demo.key", directory / "demo.crt"
    run([openssl, "req", "-new", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
         "-subj", "/CN=Empire disposable local restore drill", "-keyout", str(key), "-out", str(cert)])
    create = ["createdb", "-U", "empire_dev", "-T", "template0"]
    created = []
    try:
        for db in (source, target):
            pg(*create, db)
            created.append(db)
        run([node, "--input-type=module", "-e", """
import { databaseConfig } from './packages/core/config.ts';
import { migrate } from './packages/core/migrate.ts';
const applied = await migrate({ ...databaseConfig(), database: process.argv[1] });
if (applied.length !== 13) throw new Error('Expected 13 migrations');
""", source])
        query(source, "INSERT INTO empire_core.projects (id,name) VALUES ('restore-fixture','Synthetic restore row')")
        sanity = """
SELECT id || ':' || name FROM empire_core.projects;
SELECT count(*) FROM information_schema.tables WHERE table_schema = 'empire_core';
"""
        expected = query(source, sanity)
        assert expected.startswith(b"restore-fixture:Synthetic restore row\n")
        assert query(target, "SELECT count(*) FROM pg_namespace WHERE nspname = 'empire_core'") == b"0"

        research = sqlite3.connect(directory / "source.sqlite")
        research.execute("CREATE TABLE sample (id TEXT PRIMARY KEY, detail TEXT)")
        research.execute("INSERT INTO sample VALUES ('research-restore-fixture', 'Synthetic note')")
        research.commit()
        snapshot = sqlite3.connect(directory / "research-snapshot.sqlite")
        research.backup(snapshot)
        snapshot.close()
        research.close()

        encrypt = [openssl, "cms", "-encrypt", "-aes-256-gcm", "-binary", "-outform", "DER", str(cert)]
        decrypt = [openssl, "cms", "-decrypt", "-binary", "-inform", "DER", "-recip", str(cert), "-inkey", str(key)]
        started = time.monotonic()
        dump = pg("pg_dump", "--format=custom", "--no-owner", "--no-privileges", "-U", "empire_dev", source).stdout
        archives = {
            "postgres.cms": run(encrypt, dump).stdout,
            "research.cms": run(encrypt, (directory / "research-snapshot.sqlite").read_bytes()).stdout,
        }
        for name, archive in archives.items():
            (directory / name).write_bytes(archive)
        backup_seconds = seconds(started)
        for name, archive in archives.items():
            assert b"Synthetic" not in archive
            damaged = bytearray(archive)
            damaged[len(damaged) // 2] ^= 1
            assert run(decrypt, damaged, check=False).returncode != 0

        started = time.monotonic()
        restored_postgres = run(decrypt, (directory / "postgres.cms").read_bytes()).stdout
        pg("pg_restore", "--single-transaction", "--no-owner", "--no-privileges", "-U", "empire_dev",
           "-d", target, data=restored_postgres)
        assert query(target, sanity) == expected
        restored_research = directory / "recovered.sqlite"
        restored_research.write_bytes(run(decrypt, (directory / "research.cms").read_bytes()).stdout)
        with sqlite3.connect(restored_research) as recovered:
            assert recovered.execute("PRAGMA integrity_check").fetchone() == ("ok",)
            assert recovered.execute("SELECT id, detail FROM sample").fetchall() == [
                ("research-restore-fixture", "Synthetic note")]
        print(f"Backup/encryption {backup_seconds:.3f}s; readback/restore/verification {seconds(started):.3f}s; "
              f"PostgreSQL tables restored {expected.splitlines()[-1].decode()}; "
              "registry fixture, SQLite integrity/row and both tamper checks passed.")
    finally:
        for db in reversed(created):
            pg("dropdb", "-U", "empire_dev", db)

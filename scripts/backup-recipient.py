"""Generate an encrypted recovery key and public backup certificate for owner setup."""

import argparse
import getpass
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import warnings

OPENSSL = "/opt/homebrew/opt/openssl@3/bin/openssl"


def generate(directory, passphrase):
    key = directory / "recovery-key.pem"
    cert = directory / "recipient.pem"
    subprocess.run(
        [OPENSSL, "req", "-new", "-x509", "-newkey", "rsa:3072", "-sha256",
         "-days", "3650", "-subj", "/CN=Empire backup recovery", "-config", "/dev/null",
         "-addext", "basicConstraints=critical,CA:FALSE", "-addext", "keyUsage=critical,keyEncipherment",
         "-keyout", key, "-out", cert, "-passout", "stdin"],
        input=passphrase.encode() + b"\n", stderr=subprocess.PIPE, check=True,
    )
    key.chmod(0o600)
    with key.open("rb") as file:
        if file.readline(64).strip() != b"-----BEGIN ENCRYPTED PRIVATE KEY-----":
            raise RuntimeError("The generated key was not encrypted.")
    return key, cert


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--replacement", action="store_true", help="stage a fresh pair alongside the current pair")
    args = parser.parse_args()
    if not sys.stdin.isatty():
        raise SystemExit("Run python3 -B scripts/backup-recipient.py in the Mac's Terminal.")
    os.umask(0o077)
    base = Path.home() / "Library/Application Support/Empire"
    config = base / "replacement" if args.replacement else base
    for folder in (base, config) if args.replacement else (base,):
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        info = folder.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
            raise SystemExit("The Empire configuration directory must be owner-only.")
    recovery = config / "recovery-key-staging"
    if recovery.exists() or (config / "backup-recipient.pem").exists():
        raise SystemExit("An Empire recovery key or recipient certificate already exists.")
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        passphrase = getpass.getpass("Recovery passphrase from Apple Passwords: ")
        repeated = getpass.getpass("Repeat recovery passphrase: ")
    if len(passphrase) < 16 or any(char in passphrase for char in "\x00\r\n"):
        raise SystemExit("Choose a passphrase of at least 16 characters on one line.")
    if passphrase != repeated:
        raise SystemExit("The passphrases did not match.")
    with tempfile.TemporaryDirectory(prefix=".recipient-setup-", dir=config) as temporary:
        key, cert = generate(Path(temporary), passphrase)
        recovery.mkdir(mode=0o700)
        try:
            (recovery / cert.name).hardlink_to(cert)
            (recovery / key.name).hardlink_to(key)
            (config / "backup-recipient.pem").hardlink_to(cert)
        except BaseException:
            (recovery / cert.name).unlink(missing_ok=True)
            (recovery / key.name).unlink(missing_ok=True)
            recovery.rmdir()
            raise
    print(f"Encrypted private key for your vault: {recovery / key.name}")
    print(f"Public certificate for backups: {config / 'backup-recipient.pem'}")
    subprocess.run([OPENSSL, "x509", "-noout", "-fingerprint", "-sha256", "-in",
                    config / "backup-recipient.pem"], check=True)


if __name__ == "__main__":
    main()

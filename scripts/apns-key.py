"""Install and check the APNs token-signing key that Core uses to send push notifications.

The key never enters Git, command arguments or logs. It lives in an owner-only directory
outside the repository, next to a small non-secret settings file with its key ID, team and topic.
"""

import argparse
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

DEFAULT_DIRECTORY = Path.home() / "Library/Application Support/Empire/apns"
REPO_ROOT = Path(__file__).resolve().parents[1]
LATEST_ARCHIVE = REPO_ROOT / "apps/ios/dist/testflight/latest"
OPENSSL = "/usr/bin/openssl"
KEY_NAME = "AuthKey.p8"
SETTINGS_NAME = "apns.json"
APPLE_ID = re.compile(r"[A-Z0-9]{10}")
BUNDLE_ID = re.compile(r"[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+")


def private_directory(value):
    path = Path(value).expanduser().absolute()
    if path.resolve().is_relative_to(REPO_ROOT):
        raise ValueError("Keep the APNs key outside the repository.")
    return path


def owner_only(path, mode):
    info = path.lstat()
    kind = stat.S_ISDIR if mode == 0o700 else stat.S_ISREG
    if not kind(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != mode:
        raise ValueError(f"{path} must be owned by this user with mode {mode:04o}.")


def key_curve(pem):
    """Returns the curve name of an unencrypted PKCS #8 EC private key, read from stdin."""
    if not pem.startswith(b"-----BEGIN PRIVATE KEY-----") or len(pem) > 1024:
        raise ValueError("This is not an APNs key file. Download the .p8 file from the Keys page.")
    result = subprocess.run([OPENSSL, "pkey", "-noout", "-text"], input=pem, capture_output=True, timeout=10)
    if result.returncode:
        raise ValueError("OpenSSL could not read the key file.")
    match = re.search(rb"(?:ASN1 OID|NIST CURVE): *([A-Za-z0-9-]+)", result.stdout)
    return match.group(1).decode() if match else ""


def archive_defaults():
    team = LATEST_ARCHIVE / "apple-team"
    plist = LATEST_ARCHIVE / "Empire.xcarchive/Products/Applications/Empire.app/Info.plist"
    try:
        bundle = subprocess.run(["/usr/libexec/PlistBuddy", "-c", "Print CFBundleIdentifier", str(plist)],
                                capture_output=True, text=True, timeout=10, check=True).stdout.strip()
        return team.read_text().strip(), bundle
    except (OSError, subprocess.SubprocessError):
        return None, None


def install(directory, source, key_id, team_id, topic, keep_download):
    if not sys.stdin.isatty():
        raise ValueError("Run key installation in a local terminal.")
    source = source.expanduser().absolute()
    named = re.fullmatch(r"AuthKey_([A-Z0-9]{10})\.p8", source.name)
    key_id = key_id or (named.group(1) if named else None)
    saved_team, saved_topic = archive_defaults()
    team_id, topic = team_id or saved_team, topic or saved_topic
    if not key_id or not APPLE_ID.fullmatch(key_id):
        raise ValueError("Pass the 10-character Key ID with --key-id.")
    if not team_id or not APPLE_ID.fullmatch(team_id):
        raise ValueError("Pass the 10-character Apple Team ID with --team-id.")
    if not topic or not BUNDLE_ID.fullmatch(topic):
        raise ValueError("Pass the app's bundle ID with --topic.")
    if not stat.S_ISREG(source.lstat().st_mode):
        raise ValueError("Select the downloaded .p8 file itself.")
    pem = source.read_bytes()
    if key_curve(pem) not in ("prime256v1", "P-256"):
        raise ValueError("APNs keys use the P-256 curve. This file holds a different key.")

    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    owner_only(directory, 0o700)
    key, settings = directory / KEY_NAME, directory / SETTINGS_NAME
    if key.exists() or settings.exists():
        raise ValueError(f"A key is already installed in {directory}. Revoke it at Apple and remove that "
                         "directory before installing a replacement.")
    with os.fdopen(os.open(key, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as file:
        file.write(pem)
    with os.fdopen(os.open(settings, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
        json.dump({"key_id": key_id, "team_id": team_id, "topic": topic, "environment": "production"}, file, indent=2)
        file.write("\n")
    print(f"Installed key {key_id} for team {team_id} and topic {topic} in {directory}.")
    if keep_download:
        print(f"Delete {source} yourself once you are done with it.")
        return
    answer = input(f"Delete the downloaded copy at {source}? [y/N] ").strip().lower()
    if answer == "y":
        source.unlink()
        print("Deleted the download. Empty the Trash if the file was moved there earlier.")
    else:
        print(f"Kept {source}. Delete it once you are done with it.")


def check(directory):
    owner_only(directory, 0o700)
    key, settings = directory / KEY_NAME, directory / SETTINGS_NAME
    owner_only(key, 0o600)
    owner_only(settings, 0o600)
    values = json.loads(settings.read_text())
    if not (APPLE_ID.fullmatch(values.get("key_id", "")) and APPLE_ID.fullmatch(values.get("team_id", ""))
            and BUNDLE_ID.fullmatch(values.get("topic", "")) and values.get("environment") == "production"):
        raise ValueError(f"{settings} is incomplete.")
    if key_curve(key.read_bytes()) not in ("prime256v1", "P-256"):
        raise ValueError(f"{key} is not a P-256 key.")
    print(f"APNs key {values['key_id']}, team {values['team_id']}, topic {values['topic']}: "
          "permissions and key format are correct. This check does not contact Apple.")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--directory", default=str(DEFAULT_DIRECTORY), help="owner-only key directory")
    subcommands = parser.add_subparsers(dest="action", required=True)
    add = subcommands.add_parser("install", help="copy a downloaded AuthKey_KEYID.p8 into the key directory")
    add.add_argument("source", type=Path)
    add.add_argument("--key-id", help="defaults to the ID in the file name")
    add.add_argument("--team-id", help="defaults to the team of the latest TestFlight archive")
    add.add_argument("--topic", help="the app bundle ID; defaults to the latest TestFlight archive")
    add.add_argument("--keep-download", action="store_true", help="do not offer to delete the download")
    subcommands.add_parser("check", help="verify permissions and key format without contacting Apple")
    args = parser.parse_args()
    try:
        directory = private_directory(args.directory)
        if args.action == "install":
            install(directory, args.source, args.key_id, args.team_id, args.topic, args.keep_download)
        else:
            check(directory)
    except (OSError, ValueError, json.JSONDecodeError) as error:
        sys.exit(f"apns-key: {error}")


if __name__ == "__main__":
    main()

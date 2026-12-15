"""Set up a private credential and check direct SMB access without mounting a share."""

import argparse
import getpass
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import warnings

DEFAULT_PASSWORD_FILE = Path.home() / "Library/Application Support/Empire/nas-password"
REPO_ROOT = Path(__file__).resolve().parents[1]
SMBCLIENT = "/opt/homebrew/opt/samba/bin/smbclient"


def private_path(value):
    path = Path(value).expanduser().absolute()
    if path.resolve().is_relative_to(REPO_ROOT):
        raise ValueError("Keep the password file outside the repository.")
    return path


def set_password(path):
    if not sys.stdin.isatty():
        raise ValueError("Run password setup in a local terminal.")
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    parent = path.parent.stat()
    if parent.st_uid != os.getuid() or stat.S_IMODE(parent.st_mode) != 0o700:
        raise ValueError("The password directory must be owned by this user and have mode 0700.")
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        password = getpass.getpass("NAS password: ")
    if not password or any(char in password for char in "\x00\r\n"):
        raise ValueError("Enter a nonempty, single-line NAS password.")
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
        file.write(password + "\n")
    print("Saved the password for the local job user.")


def smb_command(host, share, account, path, command, *, directory=None):
    if not re.fullmatch(r"[a-zA-Z0-9._-]+", host) or not re.fullmatch(r"[a-zA-Z0-9._ -]+", share):
        raise ValueError("Enter a NAS hostname and a share name.")
    if not account or any(char in account for char in "%\x00\r\n"):
        raise ValueError("Enter the NAS username only.")
    info = path.lstat()
    parent = path.parent.stat()
    if parent.st_uid != os.getuid() or stat.S_IMODE(parent.st_mode) != 0o700:
        raise ValueError("The password directory must be owned by this user and have mode 0700.")
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600:
        raise ValueError("The password file must be a regular file owned by the job user with mode 0600.")
    if info.st_size < 2:
        raise ValueError("The password file is empty.")
    env = os.environ.copy()
    env.pop("PASSWD", None)
    env.pop("PASSWD_FD", None)
    env["PASSWD_FILE"] = str(path)
    args = [
        SMBCLIENT, f"//{host}/{share}", "--user=" + account, "--port=445",
        "--configfile=/dev/null", "--use-kerberos=off", "--client-protection=sign",
        "--option=client min protocol=SMB2", "--timeout=8", "--command=" + command,
    ]
    result = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                            env=env, cwd=directory, timeout=15)
    output = result.stderr + result.stdout
    if "do_connect:" in output and re.search(r"\bNT_STATUS_(HOST|NETWORK)_UNREACHABLE\b", output):
        raise ConnectionError(f"SMB connection failed: {output.strip()}")
    if result.returncode or re.search(r"\bNT_STATUS_[A-Z0-9_]+|Error reading password", output):
        raise RuntimeError(f"SMB command failed: {output.strip()}")
    return result.stdout.strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--password-file", default=str(DEFAULT_PASSWORD_FILE))
    subcommands = parser.add_subparsers(dest="action", required=True)
    subcommands.add_parser("set-password", help="enter the password in Terminal")
    probe = subcommands.add_parser("check", help="authenticate and query the SMB share")
    probe.add_argument("host")
    probe.add_argument("share")
    probe.add_argument("account")
    args = parser.parse_args()
    try:
        path = private_path(args.password_file)
        if args.action == "set-password":
            set_password(path)
        else:
            print(smb_command(args.host, args.share, args.account, path, "volume"))
    except FileExistsError:
        parser.exit(1, "The password file already exists. Use a new private path for credential rotation.\n")
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError, getpass.GetPassWarning) as error:
        parser.exit(1, f"NAS SMB operation failed: {error}\n")


if __name__ == "__main__":
    main()

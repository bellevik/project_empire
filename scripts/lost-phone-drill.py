"""Guided lost-phone drill for P20-03. Run it in Terminal on the Mac mini, with the phone and a second device nearby.

It simulates losing the iPhone and recovering access, and times each step from the moment loss is declared:
  1. Core ends the phone's session and deletes its enrolled key (the same as `npm run core:mobile -- revoke`).
  2. Core's operator token is replaced and Core restarted; the old token must be refused, the new one accepted.
  3. You remove the phone from the tailnet in the Tailscale admin console, from another device. The script waits
     until the phone disappears from this Mac's view, and you confirm it cannot reconnect on its own.
  4. You enroll the phone again as the replacement device and approve it. The script waits for it, issues a
     pairing code, and you pair and unlock with Touch ID.
The script asks before each step. Evidence, with no device names, addresses or tokens, is saved under
~/Library/Application Support/Empire/evidence/. If anything goes wrong, stop with Control-C: the Mac's own
console still reaches Core, and `npm run core:mobile -- issue` pairs the phone again.
"""

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.request

REPO = Path(__file__).resolve().parents[1]
TOKEN_FILE = REPO / ".dev/core-token"
TAILSCALE = "/opt/homebrew/bin/tailscale"
CORE = "http://127.0.0.1:4310"
EVIDENCE = Path.home() / "Library/Application Support/Empire/evidence"
ADMIN = "https://login.tailscale.com/admin/machines"


def core_status(path, token, method="GET"):
    request = urllib.request.Request(CORE + path, method=method, headers={"authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code
    except (urllib.error.URLError, TimeoutError, ConnectionError):
        return None


def phones():
    """The tailnet's iOS peers as seen from this Mac: ID and whether online. Names are never recorded."""
    status = json.loads(subprocess.run([TAILSCALE, "status", "--json"], capture_output=True, check=True).stdout)
    return {peer["ID"]: bool(peer.get("Online")) for peer in (status.get("Peer") or {}).values() if peer.get("OS") == "iOS"}


def wait(predicate, what, limit):
    started = time.monotonic()
    while time.monotonic() - started < limit:
        if predicate():
            return True
        time.sleep(2)
    print(f"  Not seen within {limit // 60} minutes: {what}.")
    return False


def ask(question):
    answer = input(f"{question} [y/N] ").strip().lower()
    return answer.startswith("y")


def step(title):
    print(f"\n== {title}")
    if not ask("Ready?"):
        raise SystemExit("Stopped before this step. Nothing further was changed.")


def main():
    if not sys.stdin.isatty():
        raise SystemExit("Run the drill in Terminal.")
    os.chdir(REPO)
    old = TOKEN_FILE.read_text().strip()
    log = {"drill": "lost-phone", "steps": {}, "answers": {}}
    print(__doc__)

    # Preflight: Core answers, the phone is on the tailnet, and the phone shows Live.
    if core_status("/v1/health", old) != 200:
        raise SystemExit("Core does not answer with the operator token. Fix that before the drill.")
    before = phones()
    online = [peer for peer, up in before.items() if up]
    if len(online) != 1:
        raise SystemExit(f"Expected exactly one online iPhone on the tailnet, found {len(online)}. Open Tailscale on the phone.")
    phone = online[0]
    if not ask("Open Empire on the phone. Does Overview show Core as Live?"):
        raise SystemExit("Get the phone Live first, then run the drill again.")
    replacement = input("Which device will be the replacement? Type 'same' (this iPhone, enrolled again) or name the kind, "
                        "such as 'iPad': ").strip() or "same"
    admin = input("Which device will you use for the Tailscale admin console? Name the kind, such as 'MacBook': ").strip()
    log["answers"].update(replacement_device=replacement, admin_device=admin)

    step("Declare the phone lost. The timer starts now.")
    t0 = time.monotonic()
    log["loss_declared_utc"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    mark = lambda name: log["steps"].__setitem__(name, round(time.monotonic() - t0, 1))

    print("Revoking the phone's Core session and enrolled key.")
    revoked = core_status("/v1/mobile/pairing", old, "DELETE")
    log["answers"]["core_revoke_http"] = revoked
    if revoked is None or not 200 <= revoked < 300:
        raise SystemExit(f"Core refused the revoke (HTTP {revoked}). Stop and check Core.")
    mark("core_session_revoked")

    print("Replacing the Core operator token and restarting Core.")
    new = secrets.token_hex(32)
    temporary = TOKEN_FILE.with_name("core-token.new")
    with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
        file.write(new + "\n")
    os.replace(temporary, TOKEN_FILE)
    subprocess.run(["/bin/launchctl", "kickstart", "-k", f"gui/{os.getuid()}/org.projectempire.core"], check=True)
    if not wait(lambda: core_status("/v1/health", new) == 200, "Core healthy with the new token", 120):
        raise SystemExit("Core did not come back with the new token. Check ~/Library/Logs/Empire/core.log.")
    log["answers"]["old_token_http"] = core_status("/v1/health", old)
    if log["answers"]["old_token_http"] == 200:
        raise SystemExit("The old operator token still works. Stop and check Core.")
    mark("operator_token_replaced")
    del old
    log["answers"]["phone_shows_locked"] = ask("On the phone, pull to refresh. Does Empire no longer show live Core data?")

    step(f"Remove the phone from the tailnet. On your {admin or 'other device'}, open {ADMIN}, "
         "find the iPhone and choose Remove.")
    if not wait(lambda: phone not in phones(), "the phone leaving the tailnet", 600):
        raise SystemExit("The phone is still on the tailnet. Remove it in the admin console and run the drill again.")
    mark("phone_removed_from_tailnet")
    log["answers"]["no_automatic_reentry"] = ask(
        "On the phone, open the Tailscale app. Is it signed out or waiting for approval, without reaching the tailnet?")
    log["answers"]["core_unreachable_from_phone"] = ask(
        "In Empire, pull to refresh. Does it fail to reach Core?")
    mark("containment_confirmed")

    step(f"Recover. Enroll the {'phone' if replacement == 'same' else replacement} in the Tailscale app and sign in. "
         f"If the admin console asks you to approve it, approve it, and restore its access rule if you use one.")
    if not wait(lambda: any(up for peer, up in phones().items() if peer != phone), "a newly enrolled iOS device online", 900):
        raise SystemExit("No new iOS device came online. Recover in the admin console, then pair with "
                         "`npm run core:mobile -- issue`.")
    mark("replacement_on_tailnet")

    print("Issuing a pairing code. Copy it straight into Empire under Settings → Private Core connection.")
    subprocess.run([str(REPO / ".dev/node-v24.24.0-darwin-arm64/bin/node"), "packages/core/mobile-pair.ts", "issue"],
                   check=True)
    log["answers"]["paired_and_live"] = ask("Pair, unlock with Touch ID, then open Overview. Does it show Core as Live?")
    mark("authorized_access_restored")

    steps = log["steps"]
    log["containment_seconds"] = steps["containment_confirmed"]
    log["restored_access_seconds"] = steps["authorized_access_restored"]
    log["finished_utc"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    EVIDENCE.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = EVIDENCE / f"lost-phone-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}.json"
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
        json.dump(log, file, indent=2)
    print(json.dumps(log, indent=2))
    print(f"\nEvidence saved to {path}. Tell Claude the drill is done.")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        raise SystemExit("\nStopped. If the phone is not paired, run: npm run core:mobile -- issue")

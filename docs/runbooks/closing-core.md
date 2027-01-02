# Closing Core: backups and the lost-phone drill

This checklist finishes [P20-03](../../tasks/P20-03.md), the last Core task. Do it in one sitting at the Mac mini, with the iPhone and a second device that can open the Tailscale admin console, such as the MacBook. Expect about an hour. Every step uses a script from the repository root, and each script asks before it changes anything.

Background: the [recovery runbook](recovery.md). The backup tool is `scripts/backup.py` and the drill is `scripts/lost-phone-drill.py`.

## 1. Decide

Each decision has a recommendation. The owner accepted all seven on 1 January 2027 ([record](../../tasks/P20-03.md#owner-decisions-1-january-2027)).

| # | Decision | Recommendation |
| --- | --- | --- |
| D1 | **What is backed up** | The Core database (registry, audit, jobs, ledger, Treasury, actions, scheduler), the research store (evidence, reviews, mechanism library, concepts and decisions) and the research schedule. Leave out secrets, which are replaced after a loss rather than restored: the APNs key, the NAS password, the Core operator token and the recovery key. Also leave out the agent work folders, which are temporary. Today one backup is under 1 MB. |
| D2 | **When it runs** | Every day at 03:30, before the research and invention runs, which start at 05:00. This meets P20's provisional target of losing at most 24 hours of data. |
| D3 | **How long archives are kept** | The newest archive of each of the last 14 days and of each of the last 12 months: at most 26 archives, about 20 MB. |
| D4 | **Who runs the job** | A login job in your signed-in session, like Core and the scheduler. The Mac signs in by itself after a restart (verified in [P01-02](../../tasks/P01-02.md)), so the job runs whenever the Mac is up. Like Core, it would miss runs only while the Mac sits at the login screen. A separate macOS user with a system job would avoid that, at the cost of a second account to maintain. |
| D5 | **The NAS account** | A dedicated NAS account that can reach only the backup share. `./backup.sh check OTHER_SHARE` proves this: the account must be refused on a share it shouldn't see. If the account you used for the P01-03 drill can see other shares, restrict it in the NAS admin first. |
| D6 | **Old key files on the Mac** | Delete them after the restore test passes. They are the first, synthetic-only key pair (`recovery-key-staging`) and the staged copy of the current encrypted key (`replacement/recovery-key-staging/recovery-key.pem`). Keep `replacement/backup-recipient.pem`: it is the current public certificate. The backup job needs only that certificate, and the private key's only home should be Apple Passwords, so that losing the Mac doesn't also expose it. |
| D7 | **Lost-phone drill** | Use the same iPhone, enrolled again, as the replacement device, and the MacBook for the Tailscale admin console. A different replacement device, such as an iPad, is equally fine. |

## 2. Backups

```sh
./backup.sh setup HOST SHARE ACCOUNT     # the NAS name, share and account from the P01-03 drill
./backup.sh check OTHER_SHARE            # write, read back, delete; and refused on another share (D5)
./backup.sh now                          # first real backup: encrypted, uploaded, read back and compared
./backup.sh install                      # daily at 03:30 (D2)
./backup.sh status                       # last result, its age, and archives on the NAS
```

`setup` stores the configuration in `~/Library/Application Support/Empire/backup.json` (outside Git) and checks that the NAS answers. It uses the NAS password already saved by `scripts/nas-smb.py set-password`. Add `--at`, `--keep-daily` or `--keep-monthly` if your choices differ from the defaults.

Every backup checks that the certificate is the v2 recovery certificate verified in P01-03, and stops if it isn't. If a scheduled backup fails, macOS shows a notification and `./backup.sh status` says why. It also warns when the newest backup is more than 26 hours old.

## 3. Restore test (measures RPO and RTO)

```sh
./backup.sh restore-test
```

This simulates losing the Mac's data now:
- It downloads the newest archive.
- It asks you to copy two things from the **Empire Backup Recovery** entry in Apple Passwords: first the Notes field, then the Password field. Press Return after each without pasting.
- It restores into a throwaway database and a new research file, checks the digests and row counts against the manifest, and starts Core against the restored copy.

Your live data is not touched. It prints and saves:
- **RPO**: the age of the newest archive.
- **RTO**: the time until the checks passed.

Afterwards, as decided in D6:

```sh
rm -r ~/Library/Application\ Support/Empire/recovery-key-staging ~/Library/Application\ Support/Empire/backup-recipient.pem
rm ~/Library/Application\ Support/Empire/replacement/recovery-key-staging/recovery-key.pem
```

## 4. Lost-phone drill

```sh
./lost-phone-drill.sh
```

The script asks before each step and times everything from the moment you declare the phone lost:

1. Core ends the phone's session and deletes its key.
2. Core's operator token is replaced and Core restarts. The old token must be refused and the new one accepted.
3. On the MacBook, you remove the iPhone at [the Tailscale admin console](https://login.tailscale.com/admin/machines). The script waits until the phone disappears. Then you confirm that Tailscale on the phone cannot reconnect by itself and that Empire cannot reach Core.
4. You sign the phone in to Tailscale again and approve it if asked. The script prints a pairing code. You pair in Empire, unlock with Touch ID and confirm that Overview shows Live.

If something goes wrong, press Control-C. The Mac's console still reaches Core, and `npm run core:mobile -- issue` pairs the phone again.

If the phone stays at "Starting…" in the Tailscale app after it was removed in the admin console, it is still using its old identity. Log out in the Tailscale app and log in again; if that fails, reinstall Tailscale. Approve the phone in the admin console if it shows "Needs approval".

## 5. Tell Claude

Say "Core checklist done". Both scripts save their evidence under `~/Library/Application Support/Empire/evidence/` and `backup-status.json`. The evidence holds no device names, addresses or tokens. Claude records it in P20-03 with your decisions. P20-03 is complete when you mark it complete.

# Push notifications (APNs)

Core sends Action Center notifications directly to Apple Push Notification service with a token-signing key ([ADR 0003](../decisions/0003-mobile-life-and-push.md)). One key serves every build of the app and does not expire. Apple shows the key for download once.

## Create the key (owner, once)

1. Sign in to [Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources/authkeys/list) with the account for team `82GL999WDL` and open **Keys**.
2. Click **+**. Name the key `Empire APNs`, select **Apple Push Notifications service (APNs)** and click **Configure**.
3. If the page offers an environment, choose **Production**. TestFlight builds use the production APNs environment. If it offers a key restriction, choose **Topic Specific** and select `com.bellevik.projectempire`. These choices limit what a leaked key could reach. Save, then click **Continue** and **Register**.
4. Click **Download**. Safari saves `AuthKey_KEYID.p8` to Downloads, where `KEYID` is the 10-character Key ID shown on the page. Do not open, paste, email or sync the file.
5. Under **Identifiers**, open `com.bellevik.projectempire` and confirm that **Push Notifications** is enabled. Xcode's automatic signing normally enables it during the next archive.

## Install the key on the Mac mini

From the repository root, in Terminal:

```sh
python3 -B scripts/apns-key.py install ~/Downloads/AuthKey_KEYID.p8
python3 -B scripts/apns-key.py check
```

The install command reads the Key ID from the file name, and the team and bundle IDs from the latest TestFlight archive. It accepts only a P-256 APNs key. It writes `AuthKey.p8` and a non-secret `apns.json` to `~/Library/Application Support/Empire/apns/`, with mode `0700` on the directory and `0600` on both files. It then offers to delete the download. Answer `y`, and empty the Trash if the file was moved there earlier. Pass `--key-id`, `--team-id` or `--topic` to override a value, and `--directory` for another location outside the repository. The check verifies permissions and the key format without contacting Apple.

Keep no other copy. A lost key causes no damage: revoke it on the Keys page, create a new one and install it. If the key may have leaked, revoke it at Apple first. Then run `rm -r ~/Library/Application\ Support/Empire/apns` and install the replacement. Core reads the key at startup, so restart Core after a replacement.

## Send a test notification

Core needs the mobile listener and push enabled:

```sh
EMPIRE_MOBILE_ENABLED=1 EMPIRE_PUSH_ENABLED=1 npm run core:start
npm run core:push -- test ACTION_ID
```

The phone must be paired with notifications allowed; Settings shows **Notifications: On**. For the synthetic phone check, run `node tasks/verification/p04-mobile.ts --cellular --push`. It prints the pairing step and the exact `core:push` command for one synthetic action. At the end it lists the decisions and push outcomes that Core recorded.

`accepted` means Apple took the notification; delivery to the phone is not confirmed. `rejected` gives Apple's reason. `BadDeviceToken`, `Unregistered` and `DeviceTokenNotForTopic` remove the registration, so the phone must pair again. `InvalidProviderToken` or `ExpiredProviderToken` means the key, Key ID or team does not match: run `python3 -B scripts/apns-key.py check` and verify the key at Apple.

## Automatic notifications and the policy

When Core runs with `EMPIRE_MOBILE_ENABLED=1` and `EMPIRE_PUSH_ENABLED=1`, it sends notifications by itself under the push policy ([what it sends](../contracts/mobile-core.md#automatic-notifications-p05-03)). With Core running, show or change the policy from the repository:

```sh
npm run core:push -- policy
npm run core:push -- policy --quiet 22:00-07:00 --digest sun 18:00
npm run core:push -- policy --critical-bypass on    # records your consent; "off" withdraws it
npm run core:push -- policy --off                   # stop automatic notifications; "--on" resumes
npm run core:push -- policy --time-zone Europe/Stockholm
```

Defaults: on, quiet hours 22:00–07:00 Stockholm time, critical notices held during quiet hours, weekly digest on Sunday at 18:00. Apply migration `0015-push-policy.sql` with `npm run core:migrate` before starting Core. Changing the policy needs no new app build.


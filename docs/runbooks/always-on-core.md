# Always-on Core for the phone

Core runs on the Mac mini from login and the iPhone reaches it privately, with no drill and no terminal ([P05-05](../../tasks/P05-05.md)). Pair once. When the 15-minute session ends, or Core restarts, Empire asks for Touch ID when you open it and renews the session.

## Parts

- **Core job.** The LaunchAgent `org.projectempire.core` (`~/Library/LaunchAgents/org.projectempire.core.plist`) runs `packages/core/server.ts` with the pinned Node.js in `.dev/`, with the mobile listener on and push on when the APNs key is installed. It binds only to loopback (4310 operator, 4311 mobile), starts at login and restarts if it stops. Logs go to `~/Library/Logs/Empire/core.log`.
- **Database.** The development PostgreSQL in Docker Desktop (127.0.0.1:55432). In Docker Desktop, turn on **Settings → General → Start Docker Desktop when you sign in**. Core retries until the database answers.
- **Login.** The Mac signs in automatically after a reboot ([P01-02](../../tasks/P01-02.md#reboot-observation)), so both start without you.
- **Private route.** A background Tailscale Serve route forwards HTTPS 443 to `http://127.0.0.1:4311`, with Funnel off, and Shields Up is off so the tailnet can reach it. The tailnet policy allows only the owner's iPhone. This is the one exposure step and stays the owner's.

## Set up (owner)

From the repository root:

```sh
npm run core:migrate                 # applies 0022-mobile-enrollment.sql
node scripts/always-on.ts install    # creates .dev/core-token if missing, starts Core at login
node scripts/always-on.ts status     # Core job running, health 200
node scripts/always-on.ts expose     # opens the private route; refuses if Serve has anything else
```

Then pair once, with a build that includes P05-05 (build 13 or later): run `npm run core:mobile -- issue` and enter the Mac's Tailscale hostname and the code under **Settings → Private Core connection**. Keep the code out of chat and logs.

## Daily use

Open Empire. If the session has ended it asks for Touch ID and renews. Cancelling leaves Core locked until you tap **Unlock Core with Touch ID**. Approvals still ask for Touch ID each time.

## Stop or revoke

- `node scripts/always-on.ts close` turns Shields Up on and removes the Core route. Core keeps running on loopback.
- `node scripts/always-on.ts uninstall` stops Core and removes the job.
- `npm run core:mobile -- revoke` ends the phone's session and deletes its enrolled key, so it must pair again. A lost phone: revoke, then close.

## Drills

The cellular drill (`tasks/verification/p04-mobile.ts --cellular`) needs ports 4310 and 4311 and an empty Serve configuration. Before a drill run `close` and `launchctl bootout gui/$(id -u)/org.projectempire.core`; afterwards run `install` and `expose` again.

# Mobile Core API

The mobile API is opt-in. Start Core with `EMPIRE_MOBILE_ENABLED=1` to open a second IPv4 loopback listener on port 4311. Private HTTPS may target port 4311 through the existing iPhone-only Tailscale grant. The Core operator API stays on port 4310. The mobile listener does not register Core’s operator, project, action, or financial routes.

| Listener | Method and path | Credential | Result |
|---|---|---|---|
| Operator | `POST /v1/mobile/pairing` | Core operator bearer | `201` with `token` and `expires_at`. Replaces any unused pairing code. |
| Operator | `DELETE /v1/mobile/pairing` | Core operator bearer | `204`. Invalidates the code and current session. |
| Mobile | `POST /v1/mobile/session` | JSON body with `code` | `201` with `token` and `expires_at`. Consumes the code and replaces any prior session. |
| Mobile | `GET /v1/mobile/dashboard` | Mobile bearer | `200` with `captured_at`, `core_status: "reachable"`, and `projects`. Each project exposes only `id`, `name`, and the registry lifecycle `status`. |
| Mobile | `DELETE /v1/mobile/session` | Mobile bearer | `204`. Revokes that session. |

Timestamps are UTC ISO 8601 strings. Random credentials contain 256 bits and use unpadded base64url. The code expires after five minutes. The device session expires after fifteen minutes and cannot refresh itself. Core stores only digests, in memory. Restarting Core invalidates both credentials. Missing, expired, used or revoked credentials return `401`; invalid JSON returns `400`. Mobile responses and operator pairing responses use `Cache-Control: no-store`. The app uses device-only Keychain storage, sends credentials only to the entered Tailscale HTTPS hostname, and rejects redirects.

The status describes successful access to the project registry. Live financial information, approvals and command execution are outside this API.

On iOS, the client stores the latest successful dashboard and its original Core timestamp in an atomic, device-protected application-support file excluded from backups. This local display copy contains no credentials. It can be read offline or after ordinary session expiry. A received Core `401`, successful session revocation in Settings, or pairing with a different Core hostname clears the saved snapshot. The user can also clear it in Settings. A revocation made while the phone is disconnected takes effect on the server immediately and clears the local copy when the app next receives a rejection.

On the Duo, Touch ID is required before the app loads the saved dashboard or starts the Core session client. The app uses the iOS biometric-only policy and keeps the unlock state only in memory. Backgrounding or relaunching the app locks Core. An enrolled fingerprint can unlock the snapshot without a network connection. [Apple LocalAuthentication](https://developer.apple.com/documentation/LocalAuthentication/logging-a-user-into-your-app-with-face-id-or-touch-id?changes=_1&language=objc)

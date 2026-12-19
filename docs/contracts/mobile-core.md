# Mobile Core API

The mobile API is opt-in. Start Core with `EMPIRE_MOBILE_ENABLED=1` to open a second IPv4 loopback listener on port 4311. Private HTTPS may target port 4311 through the existing iPhone-only Tailscale grant. The Core operator API stays on port 4310. The mobile listener does not register Core’s operator, project, or financial routes. It exposes a narrow view of the Action Center and records owner decisions through the same workflow as the operator API.

| Listener | Method and path | Credential | Result |
|---|---|---|---|
| Operator | `POST /v1/mobile/pairing` | Core operator bearer | `201` with `token` and `expires_at`. Replaces any unused pairing code. |
| Operator | `DELETE /v1/mobile/pairing` | Core operator bearer | `204`. Invalidates the code and current session, and removes the push registration. |
| Operator | `GET /v1/push/policy` | Core operator bearer | `200` with the push policy: `enabled`, `time_zone`, `quiet_start`, `quiet_end`, `critical_bypass`, `critical_bypass_consented_at`, `digest_weekday` (1 = Monday) and `digest_time`. |
| Operator | `PATCH /v1/push/policy` | Core operator bearer, JSON body with one or more of `enabled`, `time_zone`, `quiet_start`, `quiet_end` (`HH:MM`), `critical_bypass`, `digest_weekday`, `digest_time` | `200` with the updated policy. Turning `critical_bypass` on records the consent time; turning it off clears it. `400` with `invalid_time_zone` or `invalid_request`. |
| Operator | `POST /v1/push/test` | Core operator bearer, JSON body with `action_id` | `201` with `delivery_id`, `outcome` (`accepted`, `rejected` or `failed`), `apns_status` and `apns_reason`. `404` for an unknown action, `409` with `action_closed` or `no_device`, `503` with `push_unavailable` when Core runs without push. |
| Mobile | `POST /v1/mobile/session` | JSON body with `code` and optional `device_key` | `201` with `token`, `expires_at` and `approvals`. Consumes the code and replaces any prior session. `approvals` is true only when a valid device key was registered. |
| Mobile | `GET /v1/mobile/dashboard` | Mobile bearer | `200` with `captured_at`, `core_status: "reachable"`, and `projects`. Each project exposes only `id`, `name`, and the registry lifecycle `status`. |
| Mobile | `GET /v1/mobile/life` | Mobile bearer | `200` with `captured_at` and `progression`, the same `LifeProgression` the operator reads at `GET /v1/life`. Core evaluates it on read and may append audited award events, exactly as for the operator route. |
| Mobile | `GET /v1/mobile/ledger` | Mobile bearer | `200` with `captured_at` and `ledger`: the current Stockholm month's reconciliation status, target, qualifying profit, profit after subscription, after-tax profit when the closed month has tax, and the current, best and stable break-even streaks. Core computes it exactly as for `GET /v1/ledger/summary`. |
| Mobile | `GET /v1/mobile/treasury` | Mobile bearer | `200` with `captured_at` and `treasury`: the available balance (null with `blockers` when Core withholds it), evidence status, lifetime profit, tax provision, protected reserves, cumulative withdrawals, reward goals, and the latest 20 withdrawals with date, amount, goal and reversal link. No account, statement or evidence references. |
| Mobile | `GET /v1/mobile/actions` | Mobile bearer | `200` with `captured_at`, `approvals`, and up to 50 open actions. Closed and expired actions are omitted. Each action has `source`: `project`, or `core` for items Core raises itself, such as [gateway model drift](intelligence-models.md#action-center-and-push), which have a null `project_id`. |
| Mobile | `POST /v1/mobile/actions/{action_id}/approval-challenge` | Mobile bearer, JSON body with `decision_id` | `201` with `challenge` and `expires_at`. Requires a registered device key, otherwise `403`. Replaces any outstanding challenge. |
| Mobile | `POST /v1/mobile/actions/{action_id}/decisions` | Mobile bearer, `ActionDecisionInput`, and `signature` for approvals | The Action Center decision result. A missing, wrong, reused, expired or mismatched approval signature returns `403`. `complete_manually` needs `completion_evidence_reference` (1–256 characters, one line) and takes optional `actual_minutes` (1–1440); the phone offers it for any open action before its deadline, including approved ones, and it closes the action ([P05-04](../../tasks/P05-04.md)). |
| Mobile | `PUT /v1/mobile/push-registration` | Mobile bearer, JSON body with `device_token` (64 to 200 lowercase hex characters) | `204`. Replaces the single registered device. The registration outlives the session, so notifications reach the phone after the fifteen-minute session ends. |
| Mobile | `GET /v1/mobile/intelligence` | Mobile bearer | `200` with `captured_at` and `intelligence`: routing versions; routes over 30 days by task, route, outcome and reason with counts and rounded-up p50 and p95 latency for accepted routes; coding-agent runs, usage limits and reported tokens over 7 days; and each agent's pace from owner usage snapshots; and the [gateway model review](intelligence-models.md) section `models`. Aggregates only: no request content, prompts or task text. The operator reads the same view at `GET /v1/intelligence`. |
| Mobile | `GET /v1/mobile/research` | Mobile bearer | `200` with `captured_at` and `research`: `available` (false while Core has no research store), `pending` (triaged items without a review), `reviewed`, and up to 20 unreviewed `items`, each with `run_id`, `item_id`, the run's `topic_terms`, and the source `title`, `url`, `published_on`, `retrieved_on`, `kind` and `text`, and the `claim`. Blind: the filter's decision, matched terms and advisory are never sent. Items are ordered by their outcome key, so shortlisted and filtered-out items mix. The phone shows the URL's host as text and does not open it, and does not save items in its snapshot. [IG08](../../tasks/IG08.md). |
| Mobile | `POST /v1/mobile/research/reviews` | Mobile bearer, JSON body with `run_id`, `item_id` and boolean `relevant` | `201` with `recorded: true`. Records the review in the research store with the notes `Reviewed on the phone`; Core's next hourly collection turns it into a verified gateway outcome. The same answer again is accepted; `409 research_review_conflict` for a different answer, `404 research_item_not_found` for an unknown or untriaged item or a missing store. |
| Mobile | `DELETE /v1/mobile/session` | Mobile bearer | `204`. Revokes that session and removes the push registration. |

Timestamps are UTC ISO 8601 strings. Random credentials contain 256 bits and use unpadded base64url. The code expires after five minutes. The device session expires after fifteen minutes and cannot refresh itself. Core stores only digests, in memory. Restarting Core invalidates both credentials. Missing, expired, used or revoked credentials return `401`; invalid JSON returns `400`. Mobile responses and operator pairing responses use `Cache-Control: no-store`. The app uses device-only Keychain storage, sends credentials only to the entered Tailscale HTTPS hostname, and rejects redirects.

The status describes successful access to the project registry. Command execution is outside this API. The financial information is read-only: the Empire Life progression (approved 15 December 2026), and the break-even month and Treasury view above (approved 16 December 2026, P04-03). Journal entries, statements, account references, evidence references and every financial write stay operator-only. Withdrawals are recorded on the Mac; no route moves money. Research filter review (approved 19 December 2026, IG08) is the phone's only write outside the Action Center and push registration: it records whether a research finding is relevant and nothing else.

## Sensitive-action confirmation

Every approval requires a fresh signature from a P-256 key held in the device’s Secure Enclave. Reject, defer, request research and manual completion do not. Only an approval grants authority to a project. The app creates a new key at each pairing, whose private key is usable only after Touch ID with the currently enrolled fingerprints, and sends its public key as `device_key`: the 65-byte uncompressed X9.63 point, in unpadded base64url. Core keeps the key with the session, in memory.

To approve, the app requests a challenge for the action and a new `decision_id`. The challenge contains 256 random bits, expires after 60 seconds and belongs to that session, action and decision. The app shows Touch ID with the action title and any amount, then signs these UTF-8 bytes with ECDSA P-256 SHA-256 and sends the DER signature in unpadded base64url:

```
empire-mobile-approval-v1\n{challenge}\n{action_id}\n{decision_id}\napprove
```

Core consumes the challenge before it verifies the signature, so each challenge admits one attempt. Signature failures return `403`, which leaves the session in place. Action documents are append-only, so the action ID fixes the title, amount and scope the owner approved. The decision then passes through the Action Center workflow, which enforces the deadline, approval expiry, idempotency and audit. Audit events record `core-mobile-touch-id` for signed approvals and `core-mobile` for other mobile decisions. Approvals require a live connection; the app disables them offline.

On iOS, the client stores the latest successful dashboard, Life progression, ledger month and Treasury view, each with its original Core timestamp, in an atomic, device-protected application-support file excluded from backups. This local display copy contains no credentials. It can be read offline or after ordinary session expiry. A received Core `401`, successful session revocation in Settings, or pairing with a different Core hostname clears the saved snapshot. The user can also clear it in Settings. A revocation made while the phone is disconnected takes effect on the server immediately and clears the local copy when the app next receives a rejection.

On the Duo, Touch ID is required before the app loads the saved dashboard or starts the Core session client. The app uses the iOS biometric-only policy and keeps the unlock state only in memory. Backgrounding or relaunching the app locks Core. An enrolled fingerprint can unlock the snapshot without a network connection. [Apple LocalAuthentication](https://developer.apple.com/documentation/LocalAuthentication/logging-a-user-into-your-app-with-face-id-or-touch-id?changes=_1&language=objc)

## Push notifications

Core sends notifications directly to APNs, using the token-signing key in the [push runbook](../runbooks/push-notifications.md) ([ADR 0003](../decisions/0003-mobile-life-and-push.md)). Start Core with `EMPIRE_MOBILE_ENABLED=1` and `EMPIRE_PUSH_ENABLED=1`. `EMPIRE_APNS_DIRECTORY` selects a key directory other than the default. Core refuses to start if push is enabled and the key is missing or not owner-only.

The operator test sends "Empire: An action is waiting for your decision." The payload carries only `action_id`. The collapse ID is the action ID, and the notification expires at the action's deadline. The test sends only for an action the phone can open: pending, deferred, research requested, approved or approval expired. It records each outcome in `push_deliveries`, without the device token or provider token. If Apple reports the device token as invalid, unregistered or for another topic, Core removes the registration. The app asks for notification permission after pairing. A tap opens that action; reading it still needs Touch ID and a live Core read, and approval still needs Touch ID. Offline, the action cannot be decided.

### Automatic notifications (P05-03)

With push enabled, Core checks once a minute and sends under the owner's push policy. Each fact notifies at most once; routine successes never notify.

| Fact | Priority | Text after "Empire:" | Tap |
| --- | --- | --- | --- |
| Active Sentinel security incident | critical | A security incident needs your attention. | Opens the app |
| Active Sentinel drill or resource-limit pause | urgent | Sentinel paused your projects. | Opens the app |
| Core job given up after its retries, or failed scheduler task | urgent | Something failed and needs a look. | Opens the app |
| Codex scheduler paused at the usage limit | urgent | Codex work paused at the usage limit. | Opens the app |
| Undecided action, critical or high risk | critical or urgent | An action is waiting for your decision. | Opens the action |
| Undecided action, medium or low risk | low | Counted in the weekly digest | Opens the app |

Quiet hours hold urgent notices, and critical ones too unless the owner has turned on the critical bypass; held notices go out when quiet hours end. Low-priority items wait for the weekly digest ("Weekly digest: N items are waiting."), sent once per week within a day of its time and outside quiet hours, at APNs priority 5. A slot missed by more than a day is skipped and its items roll into the next digest. A notice whose fact ends first (action decided or expired, incident cleared, scheduler resumed) is never sent. A failed send is retried at the next pass, at most three times. Facts older than seven days are not replayed when push is first enabled. Outcomes are recorded in `push_notices`, `push_digests` and `push_deliveries`, without device or provider tokens.

The critical bypass controls only when Core sends. A Focus mode on the phone may still silence the notification: Apple's Critical Alerts need a separate entitlement and a new app build, which this task does not include.


## 6. Human action center (P05)
Every nonautomatable step becomes a task with title, project, reason, evidence, estimated minutes, deadline, risk, amount/currency if relevant, external official URL, instructions, approval scope and expiry. Actions: approve, reject, defer, mark manually completed, request research. Distinguish approval from external completion; never claim an external action occurred without evidence. Validate external URLs (HTTPS, allowlisted host, no secrets or arbitrary redirects); show destination before opening. Example DarkHorse task links to official ATG homepage or verified race page, not an automated bet submission. Other tasks may link to marketplace console, developer portal or broker dashboard. No credentials in URLs. Deduplicate and expire stale actions.

Notifications: urgent security/failure/budget events, genuine human blockers and weekly digest; suppress routine successes. Quiet hours configurable; critical alerts bypass only with owner consent. Batch low-priority opportunities. Track owner time via optional task duration, not invasive surveillance.

Acceptance: task arrives with valid link, push opens correct task, decision is audited, expired approval cannot execute, duplicate event produces one task.

### Phone control (owner, 2 January 2027)

The app is for doing things, not only for viewing. Whatever the owner routinely does with Empire's data should be possible in the app, with the Mac scripts as an equal path for the same Core routes. First:
- **Projects (P05-06):** register a project (name, kind such as game or app, optional store or repository link) and remove it. Removing a project keeps its money and audit history: it stops the project and archives it through the lifecycle. Only a project with no ledger entries, commands, credentials or transitions may be deleted outright, and the app says which of the two will happen before it happens.
- **Money (P05-07):** add a one-off income or cost to a project in any currency with the exchange rate shown, correct a mistaken entry by reversal, import a payout report file chosen from the iPhone's Files app, and confirm that a payout reached the bank so it counts as reconciled revenue.

Every change from the phone passes the same validation as the Mac route, is audited with the phone as the source, and is idempotent so a retried tap never doubles anything. Registering, removing and every money change need Touch ID. The phone never holds store, ad network or bank credentials: the owner downloads reports and the app only reads the chosen file.


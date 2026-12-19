# Local development on the Mac mini

Run commands from the repository root. Start the installed Docker Desktop app and use its `desktop-linux` context. This setup uses Docker Engine 28 or newer for loopback port publishing, Compose v5, Node.js 24.24.0 from [.nvmrc](../../.nvmrc), and the official PostgreSQL 17.12 Alpine image. The gateway worker runs with Python 3.11. The database is on its own Compose network and uses one CPU, at most 512 MiB of memory, and rotated logs. [Docker port publishing](https://docs.docker.com/engine/network/port-publishing) · [Node.js LTS release](https://nodejs.org/en/blog/release/v24.24.0) · [PostgreSQL support policy](https://www.postgresql.org/support/versioning/)

## Select the Node.js version

Run `nvm install` and `nvm use` to select the version in the repository. On the Mac mini used for initial setup, the verified official archive is also available locally. Run `export PATH="$PWD/.dev/node-v24.24.0-darwin-arm64/bin:$PATH"` from the repository root to use it for the current shell.

## Start PostgreSQL

Create the local password on first setup. Keep the existing file when revisiting a populated development database.

```sh
mkdir -p .dev
if [ ! -e .dev/postgres-password ]; then
  (umask 077; set -C; openssl rand -hex 32 > .dev/postgres-password)
fi
test -s .dev/postgres-password
```

The password file is ignored by Git and mounted as a Compose secret. Use database and user `empire_dev` at `127.0.0.1:55432`. The app and migrations should read the development password from the local file or a caller-provided secret. Use synthetic data.

```sh
docker --context desktop-linux compose config --quiet
docker --context desktop-linux compose up -d --wait --wait-timeout 60 db
docker --context desktop-linux compose port db 5432
docker --context desktop-linux compose ps db
```

Expect `127.0.0.1:55432` and a healthy container. The health check executes a password-authenticated TCP query. The database uses its own named volume. PostgreSQL applies the password at initialization, so changing the file alone will make the health check fail on subsequent runs with the existing volume.

## Run Core and its checks

With PostgreSQL healthy and the pinned Node version selected, run these commands from the repository root.

```sh
npm ci --ignore-scripts --no-audit
npm run check
npm run core:migrate
if [ ! -e .dev/core-token ]; then
  (umask 077; set -C; openssl rand -hex 32 > .dev/core-token)
fi
npm run core:start
```

`npm run check` type-checks TypeScript and runs Core and gateway tests. The Core test creates and removes a randomly named disposable database on the development cluster. It uses synthetic records. GitHub Actions starts the same digest-pinned PostgreSQL image and runs the same check command.

The API listens on `127.0.0.1:4310`. Set `EMPIRE_CORE_TOKEN_FILE` or `EMPIRE_DB_PASSWORD_FILE` to override the corresponding local file. Keep the token file private. The loopback prototype uses one development operator token. From a second terminal at the repository root, verify readiness without passing the token in the curl command line.

```sh
printf 'header = "Authorization: Bearer %s"\n' "$(cat .dev/core-token)" |
  curl --fail --silent --show-error --config - http://127.0.0.1:4310/v1/health
```

| Route | Behavior |
| --- | --- |
| `GET /v1/life` | Evaluates verified cosmetic milestones and returns current metrics, the catalog and its audit history |
| `GET /v1/health` | Returns 200 when PostgreSQL and the Core tables are available, or 503 otherwise |
| `GET /v1/projects` | Lists registered projects |
| `GET /v1/projects/{id}` | Retrieves a registered project |
| `POST /v1/projects/register` | Creates a project from JSON fields `id`, `name`, and an optional `manifest`. A duplicate ID returns 409. |
| `POST /v1/heartbeats` | Records health and resource usage for a registered project |
| `POST /v1/events` | Records a project job completion event |
| `POST /v1/projects/{id}/credentials/rotate` | Issues a new 24-hour credential for a registered project |
| `POST /v1/projects/{id}/commands` | Issues an expiring command allowed by the project's manifest |
| `GET /v1/projects/{id}/commands` | Polls for the oldest visible pending command with that project's credential |
| `POST /v1/projects/{id}/commands/{commandId}/acknowledge` | Records the project's outcome and returns a receipt |
| `GET /v1/actions` | Lists Action Center proposals and their current status |
| `POST /v1/actions` | Saves one operator proposal per accepted project event |
| `GET /v1/actions/{actionId}` | Reads an action and its latest decision |
| `GET /v1/actions/{actionId}/decisions` | Lists audited decisions in order |
| `POST /v1/actions/{actionId}/decisions` | Records an operator decision using a stable UUID |
| `GET /v1/actions/{actionId}/approval` | Reads a current approval with its scope, amount, and expiry |
| `POST /v1/ledger/entries` | Appends a local operator journal entry and its audit event |
| `GET /v1/ledger/entries/{entryId}` | Retrieves a recorded journal entry with the operator credential |
| `POST /v1/ledger/entries/{entryId}/reversals` | Appends the opposite amount at the original rate |
| `POST /v1/ledger/entries/{entryId}/reconciliation` | Records statement or supporting evidence for a journal entry |
| `POST /v1/ledger/months/{month}/close` | Records a close for an elapsed, reconciled calendar month |
| `POST /v1/ledger/policies` | Records reporting settings that take effect in a future month |
| `GET /v1/ledger/summary` | Shows monthly and trailing profit, settlement cash and break-even status |
| `GET /v1/ledger/export?month=YYYY-MM` | Downloads the month's journal and evidence references as CSV |
| `POST /v1/treasury/evidence` | Records the operator's reviewed cash and tax evidence |
| `GET /v1/treasury/availability` | Shows the Treasury limits and any blockers to a verified balance |
| `GET /v1/treasury/withdrawals` | Lists confirmed withdrawals and reversal records |
| `POST /v1/treasury/withdrawals` | Records a confirmed owner distribution against reviewed availability |
| `POST /v1/treasury/withdrawals/{withdrawalId}/reversals` | Appends a confirmed correction for a recorded distribution |
| `GET /v1/treasury/goals` | Shows goal progress, verified reservations and funded notices |
| `POST /v1/treasury/goals` | Creates or revises a goal using an idempotent revision ID |

Every request requires a bearer credential. Stop the API with Ctrl-C before stopping PostgreSQL.

### Run the Core worker

After running the migrations, start the worker in a separate terminal with `npm run core:worker`. Project registration writes the project, audit record, and queued job together. The worker publishes the `project.registered` event to PostgreSQL and completes the job in the same transaction. The event uses the job's ID, so retries preserve a single published event.

A claim expires after 30 seconds if the worker exits mid-job. The next worker returns expired jobs to the queue when it polls. Jobs get up to three attempts with delays of one and two seconds before retries. The `dead` status retains jobs that exhaust their attempts. To inspect them, run this query against the development database.

```sql
SELECT id, kind, attempts, last_error, updated_at
FROM empire_core.jobs
WHERE status = 'dead'
ORDER BY updated_at DESC;
```

The worker logs the job ID and outcome for each handled job. Stop it with Ctrl-C before stopping PostgreSQL. Queued and dead-letter jobs remain in the database across restarts.

### Run the mock scheduler

Start local PostgreSQL and apply the Core migrations. The scheduler uses its own tables and runs from the operator's terminal. Enqueue a task by ID, fixture, and optional previously enqueued dependency IDs. IDs are stable across retries.

```sh
npm run scheduler:mock -- enqueue example-parent success
npm run scheduler:mock -- enqueue example-child failed_checks example-parent
npm run scheduler:mock -- tick
npm run scheduler:mock -- tick
npm run scheduler:mock -- status example-child
```

Use `run` to poll the queue until interrupted, or `tick` to process one eligible task. Use `cancel <id>` to cancel a task and `resume` to clear a simulated usage pause. To repeat a walkthrough, use new task IDs. Each task records its route, attempt IDs, exit codes, acceptance result and state changes. Mock usage, branch, and artifact paths appear as null.

Supported fixtures are `success`, `failed_checks`, `cli_failure`, `usage_limit`, and `timeout`. One run can hold the slot across workers. An expired lease recovers through the same bounded retry schedule as a transient failure. Required checks can fail a task even when the fake CLI returns success. A synthetic limit pauses future claims and retains the limited task as blocked. P16-02 covers live Codex and quota integration.

For rollback, stop the mock runner and use the previous Core version against the retained database. Keep migration 0011 and the scheduler history in place.

### Run the synthetic project adapter

With Core running, use the Python example from the repository root.

```sh
python3 packages/project-sdk/mock_adapter.py register
python3 packages/project-sdk/mock_adapter.py record
python3 packages/project-sdk/mock_adapter.py sync
```

`record` saves one synthetic heartbeat and one event to `.dev/mock-adapter.sqlite3` and works while Core is offline. `sync` retries in insertion order and removes a row only after Core acknowledges that report. To exercise replay, stop Core, run `record` and then `sync`, and run `sync` again after restarting Core. The first sync exits with an error and leaves the queue in SQLite. An unchanged replay counts as an acknowledgement. Set `--token-file` when using a Core token file other than `.dev/core-token`.

The [OpenAPI document](../contracts/core.openapi.json) defines the manifest and report payloads. The [TypeScript SDK](../../packages/project-sdk/client.ts) uses the generated types. Both clients connect to IPv4 loopback. The Python example accepts the development operator token for `register` and a scoped token file for `sync`.

### Rotate a project credential and send a command

1. Use the operator client's `rotateProjectCredential(id)` after registering the project. Pass the new token to that project's client from a local secret file with mode `0600`. Core returns the token in the rotation response and stores its SHA-256 digest. Rotation replaces the previous token for subsequent authentication. If the response is lost, rotate again.
2. Register command-capable projects with the supported types in the manifest's `permitted_controls`. The operator calls `issueProjectCommand(id, { command_id, type, ttl_seconds })` with a caller-generated UUID, `pause` or `resume`, and a lifetime of 1–3,600 seconds. Reuse the same input on retry to recover the original command and expiry.
3. Use the scoped client to call `pollProjectCommands(id)`. The adapter must check the project ID, expiry, and its own safety limits before applying any effect. Make the effect idempotent by command ID or commit it together with the recorded outcome. Persist the outcome before calling `acknowledgeProjectCommand(id, commandId, { outcome })` with `applied` or `rejected`. A first acknowledgement after expiry returns 410. If Core already recorded the same outcome, the retry returns the original receipt even after expiry.

Core stores and delivers commands. Each adapter owns its execution. The Python example declares no permitted controls and continues to demonstrate report replay. Command issuance and acknowledgement appear in the Core audit table with the project and command IDs.

### Record or correct a journal entry

Use the local operator [TypeScript SDK](../../packages/project-sdk/client.ts) to call `recordLedgerEntry`. Supply a caller-generated UUID, a registered project ID or `null` for a portfolio entry, and the category. Amounts are signed integer strings in the given currency's minor units. Keep the recognition date separate from the settlement date. Use `null` while the settlement date is unknown.

Use a stable source namespace and reference for each source record. Include the account in the namespace if IDs can repeat across accounts. To retry a write, resend the original UUID and fields. Core returns the original entry on an identical retry and rejects conflicting IDs or reused source references.

For SEK, send `fx: null`. For another currency, supply the observed rate as a decimal string in SEK minor units per original minor unit, together with the rate date and evidence reference. Core stores the original amount, rate, evidence, and exact integer SEK conversion. Half-unit ties round away from zero.

Call `reverseLedgerEntry` with the original entry ID, a new UUID, and the reversal's own dates and source reference. The reversal inherits the category, currency, project and historical FX. Core records one reversal per original and keeps both records. For a corrected amount or classification, append a replacement with its own source reference after reversing the original. Use `getLedgerEntry` to retrieve either record.

### Reconcile and close a journal month

1. Compare journal entries with the platform, bank or broker statement. Call `reconcileLedgerEntry` with an account-specific evidence namespace and a stable statement line reference. The signed original amount, currency and settlement date must match. Use `statement: null` for supporting records, such as an invoice, an accrual or a noncash correction. A later statement match takes precedence and retains the supporting record. Only mark positive revenue as qualifying when the evidence establishes that it is recurring or demonstrably repeatable. A reversal follows the original entry's qualification.
2. Record an internal payout or return of investment principal as a `transfer` and record the recognized sale or realized gain separately. Keep manual evidence references stable across retries. The summary attributes profit to the recognition month and matched cash to the settlement month. Internal transfers, reserves and unrealized gains are excluded from matched cash. Financing transactions are included in matched net cash and excluded from cash received.
3. Call `closeLedgerMonth` once the Stockholm calendar month has elapsed and every entry recognized or settled in it has reconciliation evidence. Supply a reference to the review of account coverage. To show after-tax profit, supply a labeled estimated or confirmed total tax amount and its evidence. Enter the total estimate or confirmed amount, including any tax already booked. Core then deducts that total from after-subscription profit. A new review reference can record a revised tax amount. New entries or reconciliation evidence reopen affected months for review.
4. Call `getLedgerSummary` for the current month or pass a month such as `2024-01`. Use `exportLedgerMonth` for the CSV with source references, evidence and FX. Break-even uses consecutive closed months and recalculates after corrections. Trailing summaries start with the first journal activity or recorded close, with the selected month as the initial view when the journal is empty.

The default monthly target and modeled subscription are each 90,000 öre. When the journal has subscription entries for a month, their net amount replaces the modeled expense at portfolio level. Qualifying profit includes verified repeatable revenue, refunds, fees, direct costs, metered API costs and the configured share of non-subscription shared costs. The default share is 100%. Use `setLedgerPolicy` to record a different share, target or modeled subscription for a future month. The concentration figure is the largest project's share of positive qualifying revenue after journal reversals, in basis points.

### Record an Action Center decision

1. Submit a project event through the adapter or SDK. An operator can call `createAction` with that project's accepted event ID and a reviewed proposal. Supply a title, reason, evidence references, estimated minutes, deadline, risk, and instructions. Include the amount and bounded approval scope with its own expiry when applicable. Retrying the same project event and proposal returns the same action ID.
2. To enable links, set `EMPIRE_ACTION_DESTINATIONS` before starting Core. Use a whitespace-separated list of reviewed, exact HTTPS destinations. Use direct links with a lowercase hostname and a simple path. Configure a reviewed path only when it leads directly to the intended destination. The default empty list allows link-free proposals. Core returns the allowed link and its destination host for clients to display before opening. Removing a destination hides it from stored actions when Core restarts.
3. Read the current action with `getAction` and submit an approve, reject, defer, manual completion, or research decision using `recordActionDecision`. Reuse the decision UUID and payload on retry. Deferral needs a future time before the deadline. Manual completion requires an external evidence reference and can include actual minutes. Approval and manual completion have separate receipts.
4. Use `getCurrentActionApproval` to check the scope, amount and expiration of an approval. A later decision can invalidate it. The lookup is a live status read. Core records decisions locally, and a research request changes the action status. P04-01 and P05-02 supply the views and notification delivery.

To roll back Core, run the previous Core version against the retained database. Keep migration 0009 and the action records in place. The Action Center becomes available again when Core is upgraded.

### Verify Treasury availability

1. Reconcile effective journal entries and review the accounts that hold eligible funds. Using the operator SDK, call `recordTreasuryEvidence` with a new UUID and references to the review. Enter cleared, unrestricted eligible liquid funds after posted payments and withdrawals. Omit deposits, internal transfers, investment principal, gambling proceeds and other ineligible funds from that cash amount.
2. Record additional unpaid obligations and protected operating reserves as separate amounts. Exclude obligations already reflected in the reviewed cash, and exclude unpaid tax and protected reserves from the obligations amount. The tax record is the cumulative estimated or confirmed assessment, including any amounts already paid. Use `null` for missing cash or tax evidence.
3. Use `getTreasuryAvailability` to see the result and the reviewed evidence timestamp. The profit limit deducts the total tax provision, prior withdrawals and protected reserves from eligible realized profit. The cash limit deducts only unpaid tax, outstanding obligations and protected reserves from the reviewed cash. Treasury uses the lower limit, with a floor of zero.

All amounts are integer strings in öre. Positive profit entries need a settled statement match for Treasury eligibility. Actual costs and losses reduce the profit limit, and gambling gains are excluded. Booked monthly subscription charges replace the configured charge. When determining eligibility, an unmatched subscription credit cannot offset a charge without the original expense or a cleared statement match.

Availability is unset until cash and tax evidence are present and effective journal entries have reconciliation evidence. A new journal entry, evidence update, monthly close or reporting-month change can make the review stale. Reconcile the changes and record a new evidence UUID. Core keeps the earlier reviews and returns the original receipt on retry.

### Verify Empire Life progression

1. Reconcile actual journal income to a statement and close elapsed months through the ledger. `getLifeProgression` evaluates current verified wealth and reconstructs milestones from eligible closed history. It records new or corrected awards once and returns the cosmetic catalog, the next lifestyle unlock and the evidence window for each award. Furniture and workstation unlocks use cumulative wealth. Higher tiers also need three consecutive qualifying closed months.
2. Keep demonstration progress in a disposable database. Use `simulated: true` for journal simulations and backtests. Journal inspection retains that marker and reversals inherit it. Close coverage, financial reports, Treasury and Life use actual journal entries.
3. Use Treasury to record confirmed withdrawals and completed goals. Life credits those records and applies their reversals. Verified wealth uses non-gambling realized portfolio results and one subscription charge per active financial month. New losses change current progress. Reversals and backdated corrections re-evaluate the evidence for prior awards.

For a local rollback, retain migration 0010 and the award history. With Core releases from before 0010, keep simulations in a separate database because older report queries read the full journal.

### Migration recovery

`npm run core:migrate` applies pending SQL in one transaction. If a migration fails, correct the unapplied migration and rerun the command. Keep previously applied migration files byte-for-byte unchanged. For a schema correction after a successful migration, add a new numbered migration. Back up any development data you need to preserve before applying future migrations that change existing data.


### Record confirmed withdrawals and reward goals

1. Read `getTreasuryAvailability` before an external withdrawal or personal use of eligible funds. Use the reviewed cash evidence that predates the movement. A fresh cash review must reflect all previously recorded withdrawals and reversals. Keep any unrecorded movements out of that reviewed baseline so Core can apply them once when recorded.
2. After confirming the external movement, call `recordTreasuryWithdrawal` with its unique UUID, amount in integer öre, Stockholm calendar date, account alias, external evidence reference, the availability evidence ID, and owner confirmation. Include a goal ID to credit the withdrawal to that goal. Retain the same UUID and payload for retries. Use the same account alias and movement reference in any historical ledger import so Core can detect overlap.
3. For a confirmed return or correction, use `reverseTreasuryWithdrawal` with a separate UUID, date and evidence reference. Core preserves both audit records. A reversal of a withdrawal already included in reviewed cash requires a fresh cash review before Core shows a verified balance again.
4. Use `listTreasuryGoals` to see savings and withdrawals. Core reserves verified availability in goal creation order and records a funded notice once per goal. `saveTreasuryGoal` accepts a stable goal ID, a new revision UUID, a name and a target in öre. Partial withdrawals count toward the goal and a fully allocated confirmed withdrawal completes it. The Mac mini goal starts at 3,000,000 öre.

The authenticated Core endpoints and SDK provide the Treasury read model. P04-01 and P05-02 supply the iOS views and notification delivery. To roll back a local Core deployment, run the previous Core version against the retained database. Keep migration 0008 and its records in place. The previous Core only includes journal withdrawals in availability, so suspend withdrawal decisions until a version that includes the recorded distributions is restored.

## Stop PostgreSQL

```sh
docker --context desktop-linux compose stop db
```

Stopping releases the host port and preserves the volume. There is no container restart policy. Start the database explicitly before the next development session.

## If the public image pull stalls

The image is public. If Docker's configured credential helper blocks the initial pull, use an empty CLI configuration for that one download while keeping the same local Docker Desktop engine.

```sh
mkdir -p .dev/docker-anonymous
socket=$(docker context inspect desktop-linux --format '{{.Endpoints.docker.Host}}')
image=$(docker --context desktop-linux compose config --images)
docker --config .dev/docker-anonymous --host "$socket" pull "$image"
docker --context desktop-linux compose up -d --pull never --wait --wait-timeout 60 db
```

## Pause, quarantine, and restart a project

Use the local operator credential. `GET /v1/projects/{id}/lifecycle` returns the Core state and latest transition notice. Existing registrations start `active`. The legacy project registry response stays compatible with existing adapters.

1. Submit a stable `transition_id` and an `action` to `POST /v1/projects/{id}/lifecycle`. `pause` and `quarantine` restrict one project. `wind_down` moves a restricted project into winding down, and `return_to_paused` reverses that step. `resume` requires a paused or quarantined project. Reuse the same input on retry.
2. For a synthetic budget drill, use `simulate_budget_breach` with the reviewed `cap_minor` and `observed_minor` as integer minor currency units. Core applies the transition at or above the cap and records both amounts in the transition evidence. The latest transition exposes the operator notice. Real budget monitoring requires a separately approved policy and source.
3. Reversible transitions return the ID of an expiring local command when the manifest permits it. The adapter owns execution and reports its outcome through the command acknowledgement route. A null command on a reversible transition means local follow-up is required. Core retains original command records, acknowledgements, and ledger evidence.

The lifecycle change is additive. To roll back application code in development, stop Core and restart the preceding build against the retained schema. Review any restrictive states before restoring a build that predates lifecycle enforcement.

## Wind down and archive a project

1. Pause or quarantine the project, then use `wind_down`. Verify that the project's own execution has stopped before recording the archive.
2. Record the disposition of refunds, support, contracts, subscriptions, DNS, credentials, and backups. For every item, supply an evidence reference and mark it `resolved`, `retained`, or `not_applicable`. For retained items, record who owns follow-up and when it is due in the referenced evidence. Record the applicable retention policy, schedule, and custodian. Keep the approved artifacts for the code revision, results, and lessons, including findings that Discovery can reuse.
3. Using the local operator credential, submit `action: archive` through the lifecycle endpoint with a stable `transition_id` and the complete `review`. Core records the references, audit event, and terminal state together, and supersedes pending commands without issuing a new one. Use the same input on retry. Core stores the references as text. Obtain separate owner approval before any irreversible action, including customer-data deletion, contract cancellation, or liquidation.
4. Read the archived project's review with `getProjectArchive(id)` or `GET /v1/projects/{id}/archive`. The project remains listed in the registry. Lifetime figures count non-simulated project journal rows and use the ledger's realized profit categories before subscription. Corrections posted after archival appear in the figures, and the original review remains in the archive.

The archive uses the existing lifecycle and journal tables. Rolling back Core code preserves the archive rows and the archived state. Restore this build or later to read the archive via the SDK.

## Run a Sentinel emergency pause drill

1. With the local operator credential, submit a stable `incident_id` and `reason: operator_drill` to `POST /v1/sentinel/incidents`. The hold blocks new mock scheduler claims, project registrations, and project lifecycle changes and resume commands. Work already claimed can finish. Core continues accepting scoped telemetry and command acknowledgements.
2. Check `GET /v1/sentinel` for dispatch status and `GET /v1/sentinel/incidents/{id}` for the incident and its project targets. Core moves active projects to `paused`, preserves existing restrictions, and queues a five-minute `pause` only where permitted. An applied acknowledgement is the adapter's report of its action. `rejected`, `pending`, `expired`, `superseded`, and `unsupported` require project-specific follow-up. `offline` means Core has observed no recent heartbeat within twice the declared interval, or two minutes if the interval is unavailable. A recent heartbeat records contact and does not confirm the project has paused.
3. Clear the identified incident through `POST /v1/sentinel/incidents/{id}/clear`. Clearing releases the Sentinel hold, leaves independent scheduler usage pauses in effect, and leaves each project's lifecycle restricted until explicitly reviewed and resumed. A repeated request for an older incident cannot clear a newer one. Financial systems retain their own safety policies.

The Sentinel migration adds tables and a heartbeat lookup index. Keep incident history when rolling code back. Review and clear a drill through the current build before switching to a build that lacks Sentinel enforcement.

## Record local research evidence

The research CLI uses Python 3.11 and a separate SQLite database at `.dev/research.sqlite3`. Use `--db` before the subcommand to select a separate file for fixtures. Record source URLs, dates, terms status, and a factual summary or permitted excerpt. Each record links one observation to a claim as `supports` or `contradicts`, with `low`, `medium`, or `high` confidence.

```sh
python3 -B packages/research/cli.py --db .dev/research-example.sqlite3 record <<'JSON'
{
  "source": {
    "url": "https://evidence.example/catalogue",
    "title": "Synthetic catalogue",
    "retrieved_on": "2026-12-12",
    "published_on": null,
    "terms_status": "unknown",
    "kind": "summary",
    "text": "The synthetic catalogue contains a desk toolkit."
  },
  "claim": "This catalogue contains a desk toolkit.",
  "stance": "supports",
  "confidence": "medium"
}
JSON
python3 -B packages/research/cli.py --db .dev/research-example.sqlite3 claim CLAIM_ID
```

Use the returned `claim_id` to see the observations and any contradiction. The CLI stores URLs as provenance and reads submitted text as data. Use `permitted` terms for excerpts. Host case, default ports, and fragments normalize to one source URL. Query strings and path case retain their source identity. Identical text within a content kind shares one stored document across observations, and each observation retains its own attribution and dates. To preserve the database when rolling back, stop the CLI and retain the SQLite file.

## Run bounded research triage

1. Use `run-create` with a JSON document such as `{"run_id":"synthetic-triage","topic_terms":["desk toolkit"],"max_items":8}`. The run's topic terms and item limit are fixed. The limit can be 1–32 unique intake packets.
2. Use `enqueue synthetic-triage` with JSON containing `cost_sek_minor: 0` and an `evidence` object in the same format as `record`. Supply operator-reviewed local observations. The zero-spend check and item cap apply at intake. Retries of the same packet reuse the queued item. A source URL is provenance. Collection in this phase uses local import.
3. Use `triage synthetic-triage` to process the queued items. The local rules worker receives a boolean derived from the configured topic terms. It returns an advisory decision. `run-show synthetic-triage` shows shortlisted, filtered, and review-needed items with their evidence. Timeouts and worker failures preserve queued work for retry.
4. Sample filtered and shortlisted results. Use `filter-review synthetic-triage` with `{"item_id":"ITEM_ID","relevant":true,"notes":"Reason for the independent review"}`. The report counts reviewed items, missed relevant items, and irrelevant shortlist entries. These counts describe the reviewed sample. Or review on the phone: **Discover → Research review** shows unreviewed triaged items one at a time, without the filter's decision, with **Relevant** and **Not relevant** buttons ([IG08](../../tasks/IG08.md)). Core needs `EMPIRE_RESEARCH_DB` pointing at this store when it is not `.dev/research.sqlite3`.

All commands use the same local database and accept JSON on stdin when inputs are required. The triage workflow uses the built-in Python rules worker, a five-second process timeout, and the original evidence links for every processed item. Rolling back leaves the queue and reviews in the SQLite database for later use.

## Screen an opportunity

Use `python3 -B packages/research/cli.py opportunity-review < review.json` with the same database as the evidence intake. A [synthetic review fixture](../../packages/research/test_opportunities.py) provides a complete example. Use a new `review_id` for each revision and keep the same `opportunity_id`. Submitting the same review again reuses it. Matching audience, problem, and solution after case and whitespace normalization returns the existing opportunity ID across both tracks.

| Review field | Required contents |
| --- | --- |
| `track`, `concept` | `foundation` or `moonshot`, plus `audience`, `problem`, and `solution` |
| `proposer`, `skeptic` | The proposer and a different reviewer with the strongest counterargument, cheapest falsification test, and proposed test cost |
| `downside_sek_minor`, `owner_minutes_per_week` | Estimated financial downside and owner workload |
| `gates` | `lawful_compliant`, `affordable_downside`, `feasible_distribution`, `owner_burden`, and `privacy_security`. Each includes a decision of `pass`, `fail`, or `unknown`, the reason, and evidence claim IDs |
| `scores` | Integer 0–5 values for `demand_evidence`, `repeatability`, `automation`, `margin`, `speed`, `scalability`, `differentiation`, `distribution`, `owner_time`, and `upside` |
| `uncertainty`, `evidence_quality` | An uncertainty description and a separate assessed quality level with a reason |
| `forecast` | `low`, `base`, and `high` scenarios, each with a monthly profit estimate in SEK minor units, assumptions, and evidence claim IDs |

Use `opportunity-show OPPORTUNITY_ID` for the latest review, or add `--review-id REVIEW_ID` for an earlier submission. A failed gate rejects the opportunity regardless of rank. The current spend cap is 0 SEK. A claimed pass requires linked evidence with at least medium-confidence support and no recorded contradiction. A later contradiction reopens screening and can make a forecast unsupported. The reviewer owns how the linked claim supports the gate or estimate. A result of `eligible_for_proposal` is a screening outcome. Spending or launch requires separate owner approval.

The review history lives in the same standalone SQLite file. Retain the file when rolling back the CLI.

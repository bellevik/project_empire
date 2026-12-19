# Gateway model review and rollback (IG07)

Core keeps one active model version for each reviewed gateway task. The gateway uses a result only when the worker's version matches the active one. Any other result defers. Promotion and rollback therefore apply on the next call. The worker serves rules version `1` only. Before a promoted candidate yields decisions, the worker must serve it. Until then the gateway defers that task, which is the safe fallback. Migration `0019-gateway-models.sql` seeds rules `1` as active for `logs.severity`, `actions.triage`, `research.relevance` and `research.duplicate`.

All routes are operator-only on the loopback Core API. The operator token belongs to the owner, so a promotion or rollback through it counts as an owner decision. Bodies are closed JSON objects. A case is `{verified, decision, count}` for drift and `{verified, active, candidate, count}` for shadow evaluation. A decision of `null` means the model abstained. Each list holds at most 256 cases, and each count is 1 to 1,000,000. A label outside the task's pair returns `400 invalid_case`, and a task without review labels returns `404 unknown_task`.

| Route | Effect |
| --- | --- |
| `GET /v1/intelligence/models` | Active version, shadow versions, the latest drift review of the active version (`alert`, `stable` or `not_reviewed`), the version a rollback would restore, and the last 20 review events. The same section appears as `models` in `GET /v1/intelligence` and the mobile view. |
| `POST /v1/intelligence/models/drift` | `{task_type, baseline, recent}` for the active version. Records `drift_alert` or `drift_stable`; insufficient evidence records nothing. |
| `POST /v1/intelligence/models/shadow` | `{task_type, version, provider, cases}`. Registers the candidate as a shadow version and records whether it is eligible against the current active version. A shadow version never serves. |
| `POST /v1/intelligence/models/promote` | `{task_type, version}`. Refused unless the version is in shadow and its latest evaluation passed against the version that is still active (`409 shadow_evaluation_not_passed`, `shadow_evaluation_stale` or `version_not_shadow`). |
| `POST /v1/intelligence/models/rollback` | `{task_type, reason}` with reason `drift_alert` or `owner_decision`. Restores the version the active one replaced at promotion, or returns `409 no_previous_version`. |

## Review policy 1

The thresholds in `packages/intelligence-gateway/review.ts` were fixed before any review ran. Changing them requires a new policy version.

- **Metrics.** Coverage is the share of cases with a decision. Selective error is the share of decided cases that were wrong. A critical false negative is a case verified as the task's critical label that the model decided otherwise. The critical labels are `alert`, `human_review`, `relevant` and `distinct`. An abstention is a safe deferral and never a false negative.
- **Drift.** Any critical false negative counts as drift. With at least 20 cases in both windows, a coverage drop of more than 0.10 also counts, as does a selective-error rise of more than 0.05. Otherwise the review is stable, or insufficient when a window is smaller.
- **Shadow eligibility.** The candidate needs at least 20 cases and every label verified at least once. It may have no critical false negative, no lower coverage and no higher selective error than the active version. It must also be strictly better on coverage or error. Eligibility lets the owner promote the candidate; Core never promotes on its own, and a drift alert never triggers a rollback automatically.

## Action Center and push

A drift alert opens an Action Center item raised by Core (`source: "core"`, `project_id` and `source_event_id` null, risk `high`, no approval, deadline 14 days). It does so only when the task has no open drift item already. The item's evidence is `gateway-model-event:<id>`. Its audit row has no project, actor `core` and provenance `core-intelligence`. A successful promotion or rollback of the task closes its open drift items as `complete_manually` by the operator, with the promotion or rollback event as evidence. If closing fails, the model change stands and the item stays open. Push treats the item like any open action: urgent, subject to quiet hours, with the generic lock-screen text. Migration `0020-core-actions.sql` lets actions and their audit rows have Core as the source. The [runbook](../runbooks/intelligence-models.md) covers the owner's steps.

Events store aggregate metrics only. They hold no request content or case text. Verified cases come from the caller. No recurring verified-label source exists yet.

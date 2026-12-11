# Intelligence worker protocol v1

Run the Python 3.11+ worker from the repository root with:

```sh
python3 -I -B packages/intelligence-gateway/worker/decision_worker.py
```

The parent opens private stdin/stdout pipes and sends one UTF-8 JSON object per line. Each input gets one response in order. The worker uses the Python standard library. The parent owns caller authentication, project authorization, process isolation and its own I/O timeout. The worker validates the project identifier format and evaluates each request independently with no retained context.

## Request

Supply exactly these fields:

| Field | Type and constraints |
| --- | --- |
| `request_id`, `project_id`, `task_type` | 1–64 ASCII letters, digits, periods, underscores or hyphens. The first character is alphanumeric. |
| `schema_version`, `policy_version` | Integer `1`. |
| `deadline_ms` | Future Unix epoch time in milliseconds as a positive JSON safe integer. |
| `context` | Object with a compact ASCII-escaped JSON size of at most 4,096 bytes. Keep request, project, task and policy identifiers in the top-level envelope. |
| `question` | Object with `kind` and `labels`. The kind is `choice`, `boolean`, or `ordinal`. Supply 2–8 unique label IDs with nonblank definitions of up to 256 characters. Boolean IDs are `true` and `false`. Ordinal labels are listed in increasing order. |

Each label is an object with `id` and `definition`. Label IDs use the same format as request IDs. The input frame limit is 16,384 bytes including the line ending if present. Duplicate object keys, malformed UTF-8 and nonfinite numeric literals are rejected. After an oversized frame, the worker discards the rest of that line and accepts the next request.

The baseline uses caller-supplied structured observations. Send text as context data when needed. The baseline uses neither text nor label definitions to derive executable instructions.

| Task type | Supported question | Evidence |
| --- | --- | --- |
| `logs.severity` | Choice or ordinal `routine`, `alert` | `event` of `backup_overdue`, `backup_verified`, or `heartbeat_ok`. |
| `research.relevance` | Choice `irrelevant`, `relevant` | Boolean `evidence_matches`. |
| `research.duplicate` | Choice `distinct`, `duplicate` or boolean `false`, `true` | Equal nonempty string `first_key` and `second_key`. Different keys leave semantic duplication unresolved. |
| `actions.triage` | Choice `automatic`, `human_review` | `requires_approval: true` yields `human_review`. Other inputs abstain. |

## Response

The response returns the schema and policy versions, request ID when the input validates, decision status and reason, decision label or null, label scores, score semantics, model and calibration versions, route, validation status and elapsed time. Routing metadata identifies the rules provider when invoked.

- `decision` status supplies an allowed label and normalized scores for exactly the requested labels. The decision must have a unique highest score. Rules scores are raw 0 or 1 values.
- `abstain` status supplies an empty score map. Reasons include unsupported task, insufficient evidence, elapsed deadline, provider error and invalid provider output.
- `rejected` status reports invalid input before running a provider. The response omits the original input and invalid field values.

Provider scores are validated independently of classification. Rules are advisory. A parent must never treat an action-triage label as approval for external or financial actions.

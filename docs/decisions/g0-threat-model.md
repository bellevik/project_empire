# Initial threat model

| Failure or threat | Planned control | Verification task |
| --- | --- | --- |
| Stolen phone or leaked token | Revocable short-lived sessions, Keychain, scoped credentials, audited approval | P04-01, P03-02 |
| Compromised project or duplicate financial event | Per-project identity, validated commands, stable IDs, idempotency, ledger reconciliation | P03-02, P06-02 |
| Exposed public experiment | Separate public and private network boundaries, scoped identities, rate limits and rollback | P15-01 |
| Malicious research page or model output | Treat text as data, enforce schemas and deterministic policy, keep worker isolated | P09-02, IG02, IG04 |
| Runaway worker or agent | Job timeouts, resource caps, quota governor, audited pause with explicit project acknowledgements | IG04, P16-02, P20-02 |
| Disk failure or ISP outage | Encrypted off-host backups, isolated restoration, documented recovery and stale-state reporting | P01-03, P20-03 |
| Host contention | One inference worker, measurement under representative load and discretionary deferral | IG03, IG04 |

Treat project adapters, public services, research inputs, and the iOS client as distinct trust boundaries. Confirm host scope and approval before any production change. The controls above are design work pending implementation and verification.

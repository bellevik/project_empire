## 21. Delivery sequence and gates (P21)
Do not wait for the full platform before investigating revenue. Run inexpensive read-only Foundation and Moonshot research in parallel with infrastructure once budgets are agreed. Keep first release narrow and functional.

| Gate | Required outcome |
|---|---|
| G0 | Inventory, owner constraints, budgets, ADRs, task graph |
| G1 | Core, private connectivity, registry, mock adapter, audit and backups; Intelligence Gateway baseline and local candidate benchmark |
| G2 | TestFlight MVP, action center, ledger, Treasury MVP and break-even dashboard |
| G3 | Read-only investment integration; DarkHorse only if compliant data available |
| G4 | Evidence-backed Foundation and Moonshot proposals; owner selects first experiment |
| G5 | First approved prototype deployed safely, real analytics and cost tracking |
| G6 | Deterministic Codex scheduler and usage governor verified; factory repeatable |
| G7 | Empire Life MVP and achievements backed by reconciled ledger |
| G8 | First verified revenue; iterate toward 900 SEK/month |
| G9 | Three closed qualifying months >= 900 SEK; reassess allocation and taxes |
| G10 | Continuous discovery, optimization, responsible termination and expansion |

Dependencies: P01 → P02 → P03; P02A starts after inventory, baseline routing before automated research or Codex dispatch, benchmark and local integration before G4; P04/P05/P06 follow Core and contracts; P06A follows ledger reconciliation and integrates with P04; P07/P08 follow adapter and ledger; P09 can start with local evidence store after G0; P10–P13 follow research infrastructure; P14/P15 follow approvals, security and contract; P16 basic runner can start early with mock tasks, full governor after verified CLI integration; P17/P18 follow telemetry and ledger; P19 follows ledger and P06A for withdrawal achievements; P20 spans all phases. The 30,000 SEK personal withdrawal goal is a separate business outcome, not a delivery gate. G8/G9 are business outcomes, not engineering deadlines or guaranteed results.

### First Codex session checklist
1. Read blueprint; inventory existing repositories and Mac mini without modifying production.
2. Inventory local inference capacity and define P02A benchmark fixtures; produce architecture ADRs, task graph, dependency map and initial threat model.
3. Identify missing credentials/configuration and owner decisions in one consolidated action list.
4. Scaffold Core and mock project with tests in a new isolated workspace.
5. Create reproducible local development setup and CI; report actual test results.
6. Begin bounded Foundation research in parallel if authorized, with no paid calls or public deployment without approval.
7. Deliver a checkpoint report: completed tasks, evidence, blockers, costs, next ready tasks.

### Owner decisions still required
Mac mini resource headroom and benchmark-based model selection; exact subscription/usage reset and supported Codex CLI capabilities; operating and experiment budgets; maximum capital at risk per project; preferred backup destination; Apple signing and notification credentials; existing investment repository interfaces; permitted public hosting; tax/accounting treatment; current ATG/data permissions; character art direction. Defaults in this blueprint are proposals, not permission to spend. Public IP is planned, not confirmed. No existing code or infrastructure was inspected in preparing this blueprint.

### Definition of done for every task
Code and tests committed; acceptance evidence recorded; security and cost implications reviewed; docs and migration/rollback updated; no unauthorized side effects; next task dependency state updated. Report blockers rather than inventing success. The system should ultimately minimize owner time, maximize verified sustainable profit, and keep discovering original opportunities indefinitely.

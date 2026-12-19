# Contracts

- [Intelligence worker protocol](intelligence-worker.md)
- [Intelligence Gateway benchmark design](intelligence-benchmark.md)
- [Gateway model review and rollback](intelligence-models.md)
- [Empire Core project API](core.openapi.json) and [TypeScript SDK](../../packages/project-sdk/client.ts)
- [Private iOS session and dashboard API](mobile-core.md)

The Core contract describes the loopback development API. Registration accepts the original ID and name or an optional manifest. A report first receives HTTP 201. Resending equivalent JSON with the same project, report kind, and report ID returns HTTP 200 without creating a report or audit row. Reusing the same key with changed JSON returns HTTP 409. Consumers must retain the original report ID and body until Core acknowledges them.

Run `npm run contract:types` after changing the OpenAPI document. CI checks the generated types. See the [synthetic Python adapter walkthrough](../runbooks/local-development.md#run-the-synthetic-project-adapter) to exercise registration and replay locally. Scoped credentials and command execution are tracked in P03-02 in the [task graph](../../plan/index.yaml).

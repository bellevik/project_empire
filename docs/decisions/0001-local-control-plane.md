# ADR 0001 — Local control plane and deployment boundaries

Status: Proposed at G0, 2026-12-10.

Prototype a TypeScript/Fastify API, PostgreSQL, a PostgreSQL-backed durable job queue, and a separate worker on the Mac mini. Keep project storage and safety controls independent of Core. Use a mock adapter and synthetic data for the first vertical slice. Keep development isolated from existing processes and bind the local prototype to loopback.

For private production access, evaluate device-scoped Tailscale permissions and application authentication. App credentials and project credentials have separate scopes. Public experiments require an approved, separate network boundary. Choose and pin supported versions at implementation. Decide between launchd and containers after service inventory, resource measurement, and reboot testing. The private network and backup destination need separate configuration decisions.

A hosted private Core would conflict with the Mac mini-only boundary. A single process and in-memory jobs would make a smaller prototype but would not exercise durable recovery. PostgreSQL gives the prototype one persistence layer for state, jobs and replayable events.

Acceptance evidence belongs in P01–P03. Verify authenticated cellular access and unauthorized-device denial, reboot recovery, mock replay, and restore into an isolated environment before calling the respective production controls ready.

## Local development selection

P01-01 uses Docker Desktop Compose for the isolated development database. The image is pinned to PostgreSQL 17.12 by digest, the host binding is IPv4 loopback, and the development cluster has a dedicated volume, secret and resource limits. Node.js is pinned in the repository. See the [local development runbook](../runbooks/local-development.md) and [host verification](../../tasks/P01-01.md). Production service management remains a separate decision.

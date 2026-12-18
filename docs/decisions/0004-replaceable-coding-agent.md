# ADR 0004 — Replaceable coding agent

Status: Accepted by the owner, 2026-12-18.

## Context

The blueprint names Codex as the approved remote intelligence path. On 18 December 2026 the owner said Codex was a suggestion and asked that Empire stay modular, so that switching to another agent such as Claude is easy.

## Decision

- Routing names the remote tier by role, `remote-agent`, not by product (routing policy version 2). Tasks opt in with `manualAgent`; an exhausted allowance defers with `agent_quota_exhausted`.
- Each coding agent is one adapter in `packages/scheduler/agents.ts`. An adapter builds one non-interactive CLI invocation and parses that CLI's JSON events into a shared result: completed with session ID, final message and token usage, or usage limit, CLI failure or invalid output. The scheduler, deterministic checks, usage pause and records do not depend on which agent ran.
- Adapters exist for the Codex CLI (`codex exec --json`) and Claude Code (`claude -p --output-format stream-json`). `EMPIRE_AGENT` selects one (default `codex`) and `EMPIRE_AGENT_BIN` gives its absolute CLI path.
- Every adapter fails closed for unattended runs: Codex runs with `--sandbox` and its approval requests rejected; Claude Code runs with `--restricted`, `--permission-prompts none`, `--strict-mcp-config` and no shell tool. Neither may bypass approvals or sandboxing.
- Runs use the owner's signed-in subscription only. The environment passed to the CLI is an allowlist, so API keys and cloud-provider switches never reach it and a run cannot fall back to paid API billing.
- Selecting an adapter does not authorize dispatch. Real agent tasks run only when the runner starts with `EMPIRE_AGENT_DISPATCH=1`.

## Conditions for switching

Codex remains the approved and default path. Selecting Claude, or adding another agent, needs the owner's approval, one harmless read-only run that confirms the adapter's flags and event parsing on the installed version, and an updated subscription cost assumption if it changes. The constitution's wording on Codex is read through this ADR until the owner amends it.

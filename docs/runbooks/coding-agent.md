# Coding-agent tasks

Empire's scheduler can hand one task at a time to a coding agent CLI and accept the result only when a deterministic check passes ([ADR 0004](../decisions/0004-replaceable-coding-agent.md)). Real runs use the owner's subscription and need the owner's approval for each kind of work.

## Inputs

| Variable | Meaning | Default |
| --- | --- | --- |
| `EMPIRE_AGENT_DISPATCH` | `1` lets the runner start real agent turns. Without it, agent tasks wait as `ready`. | unset |
| `EMPIRE_AGENT` | `codex` or `claude`. Claude needs owner approval and a harmless check run first. | `codex` |
| `EMPIRE_AGENT_BIN` | Absolute path to the agent CLI. | ChatGPT app's bundled `codex` |
| `EMPIRE_AGENT_WORKROOT` | Task working directories must already exist inside this folder. | `~/Library/Application Support/Empire/agent-work` |

The agent CLI must be signed in to the subscription (`codex login status` or `claude auth status`). API keys in the shell are not passed to it.

## Run one task

1. Create the working directory inside the work root.
2. Write a task file, for example `task.json`:

   ```json
   {
     "prompt": "Do not run any commands or read any files. Reply with exactly: EMPIRE_SMOKE_OK",
     "workdir": "/Users/<you>/Library/Application Support/Empire/agent-work/smoke",
     "sandbox": "read_only",
     "timeout_seconds": 180,
     "check": { "final_message": "EMPIRE_SMOKE_OK" }
   }
   ```

   `sandbox` is `read_only` or `workspace_write`. `"web": true` gives the agent web search; only research collection tasks may use it ([scheduled research](scheduled-research.md)). `check` is either `final_message` (exact match) or `command`, an argument list with an absolute program path, run without a shell in the working directory; exit 0 passes.
3. With development PostgreSQL running and migrations applied (`npm run core:migrate`):

   ```sh
   npm run scheduler:mock -- enqueue-agent smoke-1 task.json
   EMPIRE_AGENT_DISPATCH=1 npm run scheduler:mock -- tick
   npm run scheduler:mock -- status smoke-1
   ```

`status` shows the run's agent, token usage, CLI result and check outcome. If the agent reports a usage limit, the task is blocked and the scheduler pauses; `npm run scheduler:mock -- resume` releases it after the reset.

## Usage snapshots and pacing

The agent CLIs report tokens per task, not how much of your allowance is left, so Empire paces from what you read on the agent's status screen (`/status` in Codex or Claude Code). Record each window with its percent used and reset time, in Stockholm time:

```sh
npm run scheduler:mock -- usage codex five_hour 2 2026-12-18T18:00
npm run scheduler:mock -- usage codex weekly 5 2026-12-23T05:00
npm run scheduler:mock -- usage codex          # show the current pace
```

Rules, per agent:

- **No snapshot for a window:** only `critical` tasks run (`five_hour_snapshot_needed` or `weekly_snapshot_needed`).
- **Reserve:** when a window is 80% used or more, only `critical` tasks run.
- **Pace:** when use is more than 10 points ahead of the elapsed share of a window, `normal` tasks wait.
- **After a reset:** the window rolls forward and its use is shown as unknown, not zero. Work continues and the agent's own usage-limit answer is the hard stop, which pauses the scheduler until `resume`.

Give a task `"priority": "critical"` in its task file only for fixes that must not wait. Critical tasks run first.


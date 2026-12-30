# Scheduled research

Empire collects research by itself ([P09-04](../../tasks/P09-04.md)). You set the research directions and how often each one runs. Empire handles the rest without a chat session:

1. **Plan.** Once a minute the scheduler runner checks the schedule. A script, not a model, does this. When a direction's slot has started, the runner creates a research run with that direction's topic terms and item cap. Then it queues one collection task for the coding agent through the gateway (`research.collect`).
2. **Collect.** The usage governor paces the task like any `normal` work ([pacing](coding-agent.md#usage-snapshots-and-pacing)). The agent gets web search and a working folder, and writes `packets.json` there. It sees the direction but not the topic terms, so it cannot pick sources to fit the filter.
3. **Check and import.** The task completes only if `collect-import` accepts the whole file. Every packet must be valid evidence, the file must stay within the item cap, and nothing in it can set cost, state, run or terms. The import then enqueues the packets at 0 SEK and the rules filter triages them. Sources that an earlier run already queued are skipped.
4. **Review.** The items appear on the phone under **Discover → Research review**, mixed into the blind queue.

## Inputs

| Input | Meaning | Default |
| --- | --- | --- |
| Schedule file | Your directions and cadence. Scheduled research is off while it does not exist. | `~/Library/Application Support/Empire/research-schedule.json` (`EMPIRE_RESEARCH_SCHEDULE`) |
| Research store | Where runs, items and your reviews live. Core reads the same file. | `.dev/research.sqlite3` (`EMPIRE_RESEARCH_DB`) |
| Python | Runs the research CLI and the import check. | `/opt/homebrew/bin/python3`, else `/usr/bin/python3` (`EMPIRE_PYTHON`) |
| Agent settings | `EMPIRE_AGENT`, `EMPIRE_AGENT_BIN`, `EMPIRE_AGENT_WORKROOT`, as for [coding-agent tasks](coding-agent.md#inputs). | Codex |

Collection folders are `research/<run id>` inside the work root.

## Write the schedule

Start from [the example](research-schedule.example.json):

```sh
mkdir -p ~/Library/Application\ Support/Empire
cp docs/runbooks/research-schedule.example.json ~/Library/Application\ Support/Empire/research-schedule.json
```

- `timeout_seconds`: the most one collection may take, 60 to 3600.
- Up to 8 `directions`, each with:
  - `id`: lowercase letters, digits and hyphens, up to 24 characters. Run IDs are `<id>-<YYYYMMDD>`.
  - `enabled`: set it to `false` to pause a direction without deleting it.
  - `description`: what to look for, in your words. The agent reads this.
  - `topic_terms`: 1 to 10 terms. The rules filter shortlists items that match them, and the agent never sees them.
  - `max_items`: 1 to 32 sources per run.
  - `every_days` and `at`: the cadence, from 1 to 28 days, at Stockholm time. Slots count from Monday 5 January 2026, so `7` always falls on a Monday and `14` on every other Monday.

Each direction runs at most one collection per slot. If a slot is missed, for example while the Mac is off, only the latest one runs; earlier slots are not made up. A collection still waiting on the governor holds back later slots for its direction. A failed collection is not retried in the same slot. The next slot runs as usual.

When you first install the schedule, each direction's latest slot is due straight away.

## Check the plan once

```sh
npm run scheduler:mock -- research-plan
npm run scheduler:mock -- status collect-<run id>
```

`research-plan` prints one line per enabled direction: `queued`, `exists` or `waiting_on_earlier_run`. Planning only queues work. Nothing runs until the runner has dispatch on.

## Run it unattended

This lets the coding agent run on its own with web search. It is your step:

```sh
node scripts/always-on.ts research-install     # login job org.projectempire.scheduler, dispatch on
node scripts/always-on.ts status               # shows "Research scheduler job"
node scripts/always-on.ts research-uninstall   # stop it
```

The job runs `npm run scheduler:mock -- run` with `EMPIRE_AGENT_DISPATCH=1`, so it also runs any other agent task you have queued. Logs are in `~/Library/Logs/Empire/scheduler.log`. The runner needs a usage snapshot for both windows before normal work runs. Record one from `/status` as described in [pacing](coding-agent.md#usage-snapshots-and-pacing). A usage-limit answer pauses the runner until `npm run scheduler:mock -- resume`.

## After a run

```sh
python3 packages/research/cli.py run-show <run id>      # items, filter decisions, your reviews, 0 SEK
```

Review the items on the phone. The filter's misses and false shortlists show in `run-show` once you have reviewed them. Change a direction's terms in the schedule; a run keeps the terms it started with.

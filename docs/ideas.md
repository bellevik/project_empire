# Owner ideas

This file keeps the owner’s ideas until someone decides what to do with them. An idea is not a task. No agent starts work on an idea without the owner asking for it, even when the idea looks small.

## How it works

- **Capture.** When the owner says something like “idea:”, “later”, “we shouldn’t forget”, or rejects something for now that may matter later, add it under **Open**. Record the date, the owner’s words in short form, and why it matters if known. Commit it with the next checkpoint.
- **Review.** At each gate review, and when the owner asks, list the open ideas and ask which to promote, keep, or drop.
- **Promote.** When the owner approves an idea, add its record to [plan/open.yaml](../plan/open.yaml) and its line to [the task index](../plan/index.yaml), and move the idea to **Promoted** with the task ID.
- **Drop.** Move dropped ideas to **Dropped** with the date and reason. Do not delete them.

## Open

- **2026-12-15 · Touch ID for more decisions.** The owner chose Touch ID for approvals only. Revisit whether reject or defer should also need a fingerprint once real actions exist.
- **2026-12-16 · Other DarkHorse ideas.** The owner disabled DarkHorse for lack of compliant data but kept it and may bring other ideas. Any new approach still needs a licensed or permitted data source ([P08-01](../tasks/P08-01.md#outcome-16-december-2026)).

- **2026-12-30 · Game income without annoyance.** The owner wants the games to earn money without being annoying, and wants Empire's researchers, not a chat agent, to find the ideas. The owner's examples:
  - Daily challenges with a limited number of high-score retries, and more retries for sale. Campaign and other modes keep unlimited retries.
  - Purely cosmetic skins.
  - A supporter pack at a good price: all skins plus some extra daily retries, forever.

  Questions for the research: do players see paid retries on a daily leaderboard as fair, or as paying to win? Which models do players praise rather than resent? This feeds the `game-income` direction in the [example research schedule](runbooks/research-schedule.example.json). It also touches the [game rules](games/README.md), which currently allow cosmetics and a one-time supporter purchase. Any rule change is the owner's decision. Consumer rules for in-game purchases belong to the legal research (P22-06).
- **2026-12-30 · Roguelite games.** The owner notes that players love roguelites, for example a recent, very popular rope-jumping game. Not for Pour Tones or Epoch Hop, but possibly for later games. This feeds the `game-genres` direction in the example schedule.
- **2026-12-30 · Games like Forge Master.** The owner loves gear-forging idle RPGs such as Forge Master and would like something in that genre, as Empire's own concept rather than a copy. This feeds the `game-genres` direction in the example schedule.
- **2026-12-31 · A hole-swallowing game without the horrendous ads.** The owner loves hole games, where you steer a hole around the ground and swallow objects to grow, and wants to make one. The owner's complaint about the existing ones is their ads. This fits the [game rules](games/README.md): use the common mechanic under Empire's own name, theme and art, with fair progression and no forced ads. P22-01 already collected the Hole It 3D App Store page. Before building, the game needs research into the genre and its player complaints, a concept and a brief, like Pour Tones and Epoch Hop. On 31 December 2026 the owner added hole games to the `games` direction in the [research schedule](runbooks/research-schedule.example.json), first collected on 4 January 2027.
- **2026-12-31 · Pourallax (pursued invention proposal).** The owner tapped **Pursue** on the first P12-02 proposal on build 17. Pourallax is a sort game with two liquid racks and shared taps, where a blocked pour on one rack makes a move on the other. It scored 63/100. The skeptic's open objection: in the example the second rack is the first with its colours renamed, so after one aligning move it is ordinary sorting. The skeptic proposed a 20-minute paper test of larger boards. Concept `invent-20261228-1` is in the research store; see [P12-02](../tasks/P12-02.md#first-real-round-31-december-2026). Promote to a task only when the owner asks; the paper test would come first.
- **2027-01-02 · A monthly result per project, with its average.** The owner wants to enter exactly how much each project gained in a given month and see the average calculated. It builds on P05-06 (projects) and overlaps [P05-07](../plan/index.yaml) (money from the phone). The Core ledger can hold it without a schema change: one entry per project and month, whose source reference makes a repeat entry idempotent and a correction a reversal. Open questions for the owner: whether "gained" means profit after costs or income alone, whether months without an entry count as zero in the average, and whether this is its own task or part of P05-07. Nothing in P05-06 has to change first.
- **2027-01-02 · Nicer Life graphics, "version 1.1".** The owner finds the Life home scene (P19-02) very simplistic. That is fine for now, but once Core is earning the owner wants nice-to-have polish, like a version 1.1. Today `apps/ios/life-scene.tsx` draws each tier from flat rectangles. The [Empire Life specification](plan/p19-empire-life.md) already allows layered 2D illustrations, furniture variants and subtle animation, and later isometric rooms, a walkable estate, seasonal decorations and a trophy room. It also says elaborate art must not block revenue work. Agent's suggestion: redraw the scenes as original vector art (react-native-svg or Skia) with depth, lighting and a day and night cycle, then give the character idle animations and add furniture variants per tier; isometric rooms could follow. Open questions for the owner: which style (flat illustrated, isometric, pixel art or something else), whether art is drawn in code by agents or comes from a licensed pack or an artist, and when it starts (for example after the first verified income, or after the `phone_control` tasks).

## Promoted

- **2027-01-02 · Do things from the phone, not only view** → [P05-06](../plan/index.yaml) (register and remove projects) and [P05-07](../plan/index.yaml) (enter income and costs, import payout reports, confirm bank payouts), with [P22-04](../plan/index.yaml) building the shared import in Core. Promoted by the owner on 2 January 2027, right after Core was finished.
- **2026-12-30 · Simple ad-funded mobile games** → [P22](plan/p22-games.md), tasks P22-01 to P22-06 in [the task index](../plan/index.yaml). Promoted by the owner on 30 December 2026. The owner's clarifications (own name and theme on a proven formula, fair progression without forced ads, procedural levels and generated graphics, one shared look) are carried into the specification.
- **2026-12-15 · Manual completion on the phone** → [P05-04](../tasks/P05-04.md). Promoted by the owner on 19 December 2026.
- **2026-12-19 · Review research filter results on the phone** → [IG08](../tasks/IG08.md). Suggested by the agent after IG07; promoted by the owner on 19 December 2026.
- **2026-12-16 · Automatic push policy** → [P05-03](../plan/index.yaml). Promoted by the owner on 17 December 2026.
- **2026-12-15 · Generated app icon** → [P04-02](../plan/index.yaml). The owner chose a teal honeycomb of seven tiled cells over a crown. It ships in the next TestFlight build.

## Dropped

None yet.

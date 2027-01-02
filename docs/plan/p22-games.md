## 22. Game studio (P22)
Promoted by the owner on 30 December 2026 from [the games idea](../ideas.md#promoted). This is an owner-selected track: it does not wait for the P13 selection or the P14 factory, but each game follows the same rules as any other project. It is independently deployable, stoppable and recoverable, and it reports costs and revenue through the project contract and the ledger.

Build simple mobile games on proven, easy-to-make formulas, and make them good. Research finds recurring formulas (mechanic, genre, session length, how the clones slow players down). Agents write the code. The owner signs up for the ad network, handles the manual Apple work and runs the signed builds.

### Research is Empire's job (owner, 30 December 2026)
Game research is a research direction inside Empire, not work done by hand in a chat session. [P22-01](../../tasks/P22-01.md) was a one-off manual run. Later game research runs through Empire's own scheduled research ([P09-04](p09-research.md)), and it looks for patterns and cycles, not only for existing games to follow: the mechanism library and the Moonshot inventor propose original concepts that combine mechanisms ([P12-02](p11-p12-moonshot.md)). Proven formulas remain a valid starting point, never the only one.

### Where the work happens (owner, 30 December 2026)
This repository is the research and planning place. Here P22 researches formulas, settles concepts with the owner, writes the design briefs that the build starts from, and connects released games to Empire so their revenue is tracked. The games themselves are built, tested, signed and released in their own repositories, outside this plan. A connected game registers as an Empire project, and its App Store proceeds and ad payouts reach the ledger through a documented import. The owner may download the payout reports by hand. The import runs in Core behind one route, so the Mac script and the phone app (P05-07) use the same parsing, deduplication and FX.

The rules for every game, the brief template, the legal checklists and a guide that AI agents follow to plan and build any new game will move to a shared games playbook repository that each game repository includes (owner, 30 December 2026; P22-07). Until then they live in [docs/games](../games/README.md).

### Product rules
- **Own game, common formula.** Use common mechanics and genres, never a specific game's name, art, characters, music or levels. Each game has its own name and theme, for example a one-tap flier through gaps sold as "Gassy Plane". Each adds at least one feature of its own. App Store Review rejects copycats and near-identical template apps (guidelines 4.1 and 4.3), so games built on the shared toolkit must still differ in substance.
- **Fair progression.** Players progress at a fair pace without paying or watching ads. There are no forced ads and no progression slowed until ads are effectively required. Optional purchases and opt-in rewarded ads give small boosts or cosmetics only. This player-friendly model is the twist that sets each game apart from the clones.
- **Endless content.** Procedural generation makes endless levels and scripts generate the graphics, so a fast pace never empties the game. Generated levels pass automatic checks before they ship: each level is solvable, difficulty rises along a steady curve, and consecutive levels differ enough.
- **One family look.** All the owner's games share one visual theme and style system, so players see they belong together and generated art looks deliberate.
- **Owner time.** Release and support work stays within the owner-time target. Prefer games with no accounts, no servers and no user content to moderate.

### Boundaries
The ad network account, tax profile, App Store privacy declaration, in-app purchase setup and every public release need owner approval with exact scope. No automatic purchase of accounts, assets or advertising. Research uses official feeds and pages whose terms allow it; no unauthorized scraping of app stores or ad libraries. Ads and analytics follow Swedish and EU privacy rules (consent where required, App Tracking Transparency on iOS), with data kept to a minimum. Revenue counts only when it is paid out and reconciled in the ledger. Game progression inside these games is unrelated to Empire Life and never touches Empire money or limits.

These rules go into every design brief, so the build repositories inherit them.

Acceptance: researched formulas become owner-chosen concepts and design briefs that a separate build can start from; a released game registers as a project and a sample of its payout reports imports into the ledger without double counting, with reconciliation evidence; nothing is published, monetized or signed up for from this repository.

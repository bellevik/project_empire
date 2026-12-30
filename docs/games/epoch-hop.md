# Epoch Hop (proposed name)

A tap-to-jump vertical climber through a tower of eras. Chosen by the owner on 30 December 2026 ([P22-02](../../tasks/P22-02.md)). Read the [rules for every game](README.md#rules-for-every-game) first. The formula is the common momentum climber; the name, characters, art and tower design of the game that inspired the owner are not used.

**Name:** Epoch Hop is a proposal for the owner to confirm. On 30 December 2026, Apple's App Store search returned no app of that name; recheck it and run a trademark search before release.

**Character (proposal):** a small time-hopping courier with a long scarf. Their outfit changes with each era, as a visible sign that a new era has begun. The owner confirms or changes this; a family mascot may replace it later.

## Core loop

- The tower is a shaft between two walls with one platform per floor.
- The courier runs on their own and turns around at the walls. One tap jumps.
- Running without stopping builds speed. The faster the run, the higher the jump.
- A jump that skips two or more floors starts a combo; chained combo jumps multiply the score, as in the formula.
- After the first few floors the view starts scrolling up and slowly speeds up. Falling off the bottom ends the run. Retry is instant.

## Tower of eras (own feature)

The owner's rule: about every 100 floors something changes, through a set number of eras, after which the tower loops.

| Floors | Era | Platforms | New hazard or change |
| --- | --- | --- | --- |
| 0–99 | Stone age | Rock ledges | None; learn the jump |
| 100–199 | Castle | Stone battlements | Swinging banners that block some jumps |
| 200–299 | Clockwork factory | Moving gears and belts | Conveyor platforms that push the courier |
| 300–399 | Neon city | Billboards and fire escapes | Platforms that flicker on and off in a rhythm |
| 400–499 | Space station | Gantries | Low gravity: higher, floatier jumps |
| 500+ | Loop | Back to stone age | Second lap: faster scroll and a new tint each lap |

- The courier's outfit, the palette, the music and the background change at each border. A short "new era" banner marks the change without stopping play.
- Each era's hazard is introduced gently over its first floors, so the change feels new rather than punishing.
- The era list and order are a proposal; the owner can change them.

## Daily tower (own feature)

- Every day gives one tower, the same for everyone, generated from the date's seed (UTC).
- The player races a faint replay of their own best run on that tower. Physics uses a fixed time step, so a replay is just the seed plus the recorded taps, stored on the device. No server is needed.
- Optional: a Game Center leaderboard for the daily tower.

## Generation and checks

- **Generator:** each floor's platform gets a position and a width from the seed, within the era's rules and the depth's difficulty.
- **Reachability check:** simulate the jump arc at the slowest speed a player can reasonably have at that floor. Every platform must be reachable from the one below without a combo. Combos are a reward, never a requirement.
- **Curve:** platforms narrow and scroll speed rises with depth, up to caps; hazard density rises within each era and resets slightly at each era border.
- **Checks over at least 1,000 seeds:** every floor reachable for the first 1,000 floors; scroll speed never outruns the reachable climb rate; difficulty inside the band for its depth; consecutive floors not identical.

## Fair progression

- No lives, no paid continues, no energy. Retry is instant and free.
- Height milestones unlock cosmetics (outfits, scarf colours, trails) by playing.
- Optional: cosmetic packs, a one-time supporter purchase, and opt-in rewarded ads that give cosmetic currency only. No boosts that change a daily tower result.

## Look

Side-on, flat vector art generated from each era's style tokens: blocky stone, banners, gears, neon outlines, gantries. The courier is a few simple shapes with a physics-driven scarf.

## First build milestone

Done when: the game plays in the iOS simulator with all five eras and the loop; the daily tower and the best-run replay work offline; the reachability and curve checks pass in tests over at least 1,000 seeds; there are no ads, purchases, network calls or tracking yet; and the owner can try it in an internal TestFlight build.

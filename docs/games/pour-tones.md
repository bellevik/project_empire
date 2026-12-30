# Pour Tones

A colour sort game where every colour is a musical note. Chosen by the owner on 30 December 2026 ([P22-02](../../tasks/P22-02.md)). Read the [rules for every game](README.md#rules-for-every-game) first.

**Name:** Pour Tones. On 30 December 2026, Apple's App Store search returned no app of that name; recheck it and run a trademark search before release.

## Core loop

The board has tubes, each holding up to four pieces. Tap a tube, then another, to pour: the run of same-coloured pieces on top moves across, as many as fit, onto an empty tube or a matching top colour. A level is solved when every tube is empty or full of one colour. Sessions last a few minutes, one level at a time.

## The sound (own feature)

- Each colour is a note from one pentatonic scale, so any notes played together sound consonant.
- Every pour plays its colour's note. A tube that becomes full of one colour plays a short chord built on that note.
- A solved level plays all its chords as a little phrase. Each solve sounds different.
- Instruments (soft piano to start; marimba, music box and synth as cosmetics) change the sound, not the game.
- Sound is synthesised in code. With the sound off, every event still has a visual flourish and a haptic.
- **Stretch, for differentiation:** a listening mode where some pieces show only a neutral colour until poured, so the player sorts partly by ear. Add it if App Review needs a stronger difference.

## Level generation and checks

- **Generator:** from a seed, place K colours × 4 pieces in K tubes plus empty tubes, shuffled. Run a solver (breadth-first or A* over canonical board states, with tube order ignored) and reject unsolvable boards.
- **Difficulty measure:** the solver's shortest solution length plus the number of dead-end states near the start. Store both with the level.
- **Curve:** start with 3 colours and 2 empty tubes. Add colours gradually up to about 12. Later, add the 5-piece tube and one-way tubes, a few levels apart, each introduced on an easy level. Every fifth level or so is a breather, easier than the band.
- **Checks over at least 1,000 seeds per stage:** every level solvable; no tube complete at the start; difficulty inside the band for its position, with no jump bigger than the agreed step; no two levels in a row with the same canonical board.
- **Endless calm mode:** random levels from the current comfort band, no level count, no score pressure.

## Fair progression

- Undo is unlimited and free. Restart is free.
- An extra empty tube is free to use, once per level, when the player is stuck. It is never sold.
- No lives, timers, energy or paid hints.
- Optional: instrument and tube-style cosmetics, a one-time supporter purchase, and opt-in rewarded ads that give cosmetic currency only.

## Look

Glass tubes with rounded ends. Each colour also has a pattern (dots, stripes, rings and so on) for colour-blind players. Pouring animates as liquid. Colours, patterns and notes come from the style-token file.

## First build milestone

Done when: the game plays in the iOS simulator under the name Pour Tones; the level generator and its checks pass in tests over at least 1,000 seeds; there are no ads, purchases, network calls or tracking yet; and the owner can try it in an internal TestFlight build.

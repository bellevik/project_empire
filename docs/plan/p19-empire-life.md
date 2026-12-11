## 19. Empire Life: real-world incremental game (P19)
Build a persistent little character whose lifestyle visually reflects verified financial success. Start in a cramped apartment with a battered laptop, cheap furniture and a tiny desk. Upgrade clothing, workstation, furniture, home, garden, vehicles, office and eventually headquarters, estates and absurd luxury environments. The character is cosmetic: no clicker income, passive in-game currency, paid boosts, wagering rewards or real purchases. No mechanic can alter a project's risk or spending. The app should feel like an incremental game even though the only financial progression comes from real-world results.

### Progression model
Use cumulative verified non-gambling portfolio profit after operating costs and incremental subscription as lifetime wealth; exclude deposits, unrealized gains, projections and test data. Track sustained qualifying monthly profit separately. A home tier requires both its monthly threshold sustained for three closed months and a cumulative wealth threshold (proposed default: three times the monthly threshold). Lower-tier cosmetic unlocks may use cumulative profit alone. Negative results reduce current wealth and income streak, but do not confiscate previously earned cosmetic trophies; display current financial reality separately. Corrections can invalidate erroneously awarded achievements with an audit record. Never incentivize extra financial risk to unlock a reward. No actual spending on virtual homes.

| Monthly qualifying profit (SEK) | Lifestyle milestone |
|---:|---|
| 0 | Cramped apartment, old laptop |
| 100 | Better furniture |
| 500 | Improved workstation |
| 900 | AI pays for itself, upgraded office |
| 2,500 | Comfortable apartment |
| 5,000 | Dedicated home office |
| 10,000 | Nice house |
| 25,000 | Luxury house |
| 50,000 | Mansion |
| 100,000 | Corporate headquarters |
| 250,000 | Private estate |
| 1,000,000 | Personal island |
| Beyond | Extensible prestige environments, no cap |

Use a data-driven tier catalog and achievement definitions with versioned predicates. Add new tiers without app rebuild when existing assets suffice; new artwork ships through approved app updates or trusted asset bundles. Start with layered 2D character and room illustrations, subtle animations and furniture variants; use original or properly licensed assets. Later consider isometric rooms, walkable estate, seasonal decorations, trophy room and headquarters expansion. Do not block core revenue work on elaborate art. Character has optional name and appearance customization. Show next unlock, progress bar, exact requirement and source metrics. Celebrate verified milestones with optional haptics and animations; respect reduced motion. No daily streak pressure or notifications urging spending.

### Personal reward progression
Keep three independent progression tracks: sustained monthly profitability (lifestyle), cumulative verified net profit (wealth), and confirmed personal withdrawals (real-world rewards). Spending money never removes valid earned cosmetic unlocks. Add Payday (first withdrawal), It Actually Works (1,000 SEK cumulative withdrawals), Treat Yourself (first completed personal goal), The First Dividend (10,000 SEK cumulative withdrawals), The New Machine (completed 30,000 SEK Mac mini goal), Money Well Spent (50,000 SEK), Six Figures (100,000 SEK), and Millionaire’s Payday (1,000,000 SEK). All withdrawal thresholds use confirmed cumulative withdrawals, not simulated funds. No reward may encourage increased financial risk or unnecessary spending.

### Achievements
- Hello, World: first production project deployed.
- First Blood: first verified eligible krona of profit.
- The Machines Pay Rent: stable 900 SEK/month milestone.
- Diversification: three independent projects profitable in a closed month.
- Look Ma, No Hands: seven days of healthy operation without required manual intervention (no reward for ignoring alerts).
- The Scientist: 100 distinct completed experiment evaluations, not generated ideas.
- Survival of the Fittest: first failed experiment responsibly archived.
- Viral Infection: 100,000 verified human users on one experiment, excluding bots/test traffic.
- Sleeping CEO: verified eligible revenue received during configured sleep hours, without sleep tracking.
- The Corporation: ten independently profitable projects in a closed month.
- Escape Velocity: 100,000 SEK cumulative eligible portfolio net profit.
- Numbers Go Brrr: 1,000,000 SEK cumulative eligible portfolio net profit.
- Additional hidden achievements for reliability, cost reduction, successful recovery, first international customer and original inventions; no rewards for gambling, leverage, trading volume or risky behavior.

Life screen: character scene, current home, wardrobe, furniture collection, trophy room, lifetime stats, achievement categories, locked previews, milestone history and financial source explanation. Overview includes compact character scene and next milestone. Server calculates authoritative unlocks; client renders state only. Use idempotent achievement events and versioned rules; no duplicate rewards on replay. Keep demo save separate from production.

Acceptance: zero-income character starts in basic room; verified fixture unlocks correct cosmetics; unrealized gain, deposit, backtest and gambling win unlock nothing; negative month breaks streak; replay produces no duplicate trophy; accessibility and reduced motion tested; app shows true financial results even when historical cosmetics remain unlocked.

### Intelligence achievements
- Back to Basics: first verified replacement of a Codex task by rules.
- The Discriminator: first validated local discriminative workflow.
- No Words Necessary: 10,000 unique validated non-generative decisions.
- Quota Guardian: measured reduction in Codex usage with maintained quality.
- Occam’s Razor: ten independently validated simplifications.
Count only real useful tasks, not retries, synthetic traffic or artificial loops; cosmetic rewards only.

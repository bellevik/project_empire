import type { LifeProgression, LifeRule } from './life';

// Synthetic example in Core's LifeProgression shape. It is not real financial data.
// Two homes were earned, then a loss lowered current wealth below the second home's threshold.
const wealth = '120000';
const earned: Record<string, string> = {
  'first-blood': '2026-08-04T06:00:00.000000Z',
  'better-furniture': '2026-09-03T06:00:00.000000Z',
  'improved-workstation': '2026-11-02T06:00:00.000000Z',
};

type Entry = [id: string, title: string, track: LifeRule['track'], metric: LifeRule['metric'], threshold: string,
  monthly?: string, asset?: boolean];
const homes: [string, string, number][] = [
  ['better-furniture', 'Better furniture', 100], ['improved-workstation', 'Improved workstation', 500],
  ['upgraded-office', 'Upgraded office', 900], ['comfortable-apartment', 'Comfortable apartment', 2_500],
  ['dedicated-home-office', 'Dedicated home office', 5_000], ['nice-house', 'Nice house', 10_000],
  ['luxury-house', 'Luxury house', 25_000], ['mansion', 'Mansion', 50_000],
  ['corporate-headquarters', 'Corporate headquarters', 100_000], ['private-estate', 'Private estate', 250_000],
  ['personal-island', 'Personal island', 1_000_000],
];
const catalog: Entry[] = [
  ...homes.map(([id, title, sek]): Entry => sek < 900
    ? [id, title, 'lifestyle', 'wealth', String(sek * 300), undefined, true]
    : [id, title, 'lifestyle', 'sustained_income', String(sek * 300), String(sek * 100), true]),
  ['first-blood', 'First Blood', 'wealth', 'wealth', '100'],
  ['the-machines-pay-rent', 'The Machines Pay Rent', 'lifestyle', 'sustained_income', '0', '90000'],
  ['diversification', 'Diversification', 'operations', 'profitable_projects', '3'],
  ['the-corporation', 'The Corporation', 'operations', 'profitable_projects', '10'],
  ['escape-velocity', 'Escape Velocity', 'wealth', 'wealth', '10000000'],
  ['numbers-go-brrr', 'Numbers Go Brrr', 'wealth', 'wealth', '100000000'],
  ['payday', 'Payday', 'withdrawals', 'withdrawals', '1'],
  ['it-actually-works', 'It Actually Works', 'withdrawals', 'withdrawals', '100000'],
  ['treat-yourself', 'Treat Yourself', 'withdrawals', 'completed_goal', '1'],
  ['the-first-dividend', 'The First Dividend', 'withdrawals', 'withdrawals', '1000000'],
  ['the-new-machine', 'The New Machine', 'withdrawals', 'completed_goal', '3000000'],
  ['money-well-spent', 'Money Well Spent', 'withdrawals', 'withdrawals', '5000000'],
  ['six-figures', 'Six Figures', 'withdrawals', 'withdrawals', '10000000'],
  ['millionaires-payday', 'Millionaire’s Payday', 'withdrawals', 'withdrawals', '100000000'],
];

const rules: LifeRule[] = catalog.map(([id, title, track, metric, threshold, monthly, asset]) => ({
  id, title, track, metric, threshold, version: 1,
  monthly_profit_sek_minor: monthly ?? null, consecutive_months: monthly ? 3 : null, asset: asset ? id : null,
  earned_at: earned[id] ?? null,
  progress: metric === 'wealth' || metric === 'sustained_income' ? wealth : '0',
  // The latest closed month was a loss, so every monthly streak restarts at zero.
  qualifying_streak: monthly ? 0 : null,
}));

const event = (n: number, achievement_id: string, through_month: string, observed: string) => ({
  event_id: `00000000-0000-4000-8000-00000000019${n}`, achievement_id, rule_version: 1,
  transition: 'earned' as const, previous_event_id: null, recorded_at: earned[achievement_id],
  basis: { as_of: earned[achievement_id].slice(0, 10), evaluated_at: earned[achievement_id], through_month,
    observed, goal_id: null, goal_target_sek_minor: null, qualifying_streak: null },
});

export const syntheticLife: LifeProgression = {
  as_of: '2026-12-14',
  wealth_sek_minor: wealth,
  confirmed_withdrawals_sek_minor: '0',
  latest_elapsed_month: '2026-11',
  latest_month_qualifying_profit_sek_minor: '-45000',
  qualifying_streak: 0,
  lifestyle_id: 'improved-workstation',
  lifestyle_asset: 'improved-workstation',
  next_lifestyle_id: 'upgraded-office',
  rules,
  history: [
    event(1, 'first-blood', '2026-08', '4200'),
    event(2, 'better-furniture', '2026-09', '61000'),
    event(3, 'improved-workstation', '2026-10', '165000'),
  ],
};

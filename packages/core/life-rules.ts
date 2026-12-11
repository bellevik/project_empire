import type { components } from '../project-sdk/schema.ts';

type LifeRule = components['schemas']['LifeRule'];
type Rule = Pick<LifeRule, 'id' | 'title' | 'track' | 'metric'> & {
  version: number;
  threshold: bigint;
  monthly?: bigint;
  asset?: string;
  goal?: string;
};

export const basicLifestyle = { id: 'cramped-apartment', asset: 'cramped-apartment' };
export const macMiniGoalId = '00000000-0000-4000-8000-000000000001';
export const stableMonthlyProfit = 90_000n;
export const requiredMonths = 3;

const lifestyles = [
  ['better-furniture', 'Better furniture', 100n],
  ['improved-workstation', 'Improved workstation', 500n],
  ['upgraded-office', 'Upgraded office', 900n],
  ['comfortable-apartment', 'Comfortable apartment', 2_500n],
  ['dedicated-home-office', 'Dedicated home office', 5_000n],
  ['nice-house', 'Nice house', 10_000n],
  ['luxury-house', 'Luxury house', 25_000n],
  ['mansion', 'Mansion', 50_000n],
  ['corporate-headquarters', 'Corporate headquarters', 100_000n],
  ['private-estate', 'Private estate', 250_000n],
  ['personal-island', 'Personal island', 1_000_000n],
] as const;

export const lifeRules: readonly Rule[] = [
  ...lifestyles.map(([id, title, sek]): Rule => ({
    id, title, track: 'lifestyle', metric: sek < 900n ? 'wealth' : 'sustained_income',
    threshold: sek * 300n, monthly: sek < 900n ? undefined : sek * 100n, version: 1, asset: id,
  })),
  { id: 'first-blood', title: 'First Blood', track: 'wealth', metric: 'wealth', threshold: 100n, version: 1 },
  { id: 'the-machines-pay-rent', title: 'The Machines Pay Rent', track: 'lifestyle', metric: 'sustained_income',
    threshold: 0n, monthly: stableMonthlyProfit, version: 1 },
  { id: 'diversification', title: 'Diversification', track: 'operations', metric: 'profitable_projects',
    threshold: 3n, version: 1 },
  { id: 'the-corporation', title: 'The Corporation', track: 'operations', metric: 'profitable_projects',
    threshold: 10n, version: 1 },
  { id: 'escape-velocity', title: 'Escape Velocity', track: 'wealth', metric: 'wealth',
    threshold: 10_000_000n, version: 1 },
  { id: 'numbers-go-brrr', title: 'Numbers Go Brrr', track: 'wealth', metric: 'wealth',
    threshold: 100_000_000n, version: 1 },
  { id: 'payday', title: 'Payday', track: 'withdrawals', metric: 'withdrawals', threshold: 1n, version: 1 },
  { id: 'it-actually-works', title: 'It Actually Works', track: 'withdrawals', metric: 'withdrawals',
    threshold: 100_000n, version: 1 },
  { id: 'treat-yourself', title: 'Treat Yourself', track: 'withdrawals', metric: 'completed_goal',
    threshold: 1n, version: 1 },
  { id: 'the-first-dividend', title: 'The First Dividend', track: 'withdrawals', metric: 'withdrawals',
    threshold: 1_000_000n, version: 1 },
  { id: 'the-new-machine', title: 'The New Machine', track: 'withdrawals', metric: 'completed_goal',
    threshold: 3_000_000n, goal: macMiniGoalId, version: 1 },
  { id: 'money-well-spent', title: 'Money Well Spent', track: 'withdrawals', metric: 'withdrawals',
    threshold: 5_000_000n, version: 1 },
  { id: 'six-figures', title: 'Six Figures', track: 'withdrawals', metric: 'withdrawals',
    threshold: 10_000_000n, version: 1 },
  { id: 'millionaires-payday', title: 'Millionaire’s Payday', track: 'withdrawals', metric: 'withdrawals',
    threshold: 100_000_000n, version: 1 },
];

export type LifeRuleDefinition = (typeof lifeRules)[number];

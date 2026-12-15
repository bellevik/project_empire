import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lifeFrom, lifeView, meters, requirement, sekMinor } from './life.ts';
import { syntheticLife } from './life-fixture.ts';
import { lifeRules } from '../../packages/core/life-rules.ts';

const kr = (value) => new Intl.NumberFormat('sv-SE', {
  style: 'currency', currency: 'SEK', minimumFractionDigits: 0, maximumFractionDigits: 2,
}).format(value);
const clone = () => structuredClone(syntheticLife);

test('the synthetic fixture uses Core’s exact catalog', () => {
  assert.deepEqual(syntheticLife.rules.map(({ id, title, track, metric, version, threshold, monthly_profit_sek_minor, asset }) =>
    ({ id, title, track, metric, version, threshold, monthly_profit_sek_minor, asset })),
  lifeRules.map(({ id, title, track, metric, version, threshold, monthly, asset }) => ({
    id, title, track, metric, version, threshold: String(threshold),
    monthly_profit_sek_minor: monthly === undefined ? null : String(monthly), asset: asset ?? null,
  })));
});

test('accepts a complete progression and drops fields the app does not render', () => {
  const input = clone();
  input.extra = 'ignored';
  input.rules[0].extra = 'ignored';
  input.history[0].basis.extra = 'ignored';
  assert.deepEqual(lifeFrom(input), syntheticLife);
});

test('rejects malformed or inconsistent progression', () => {
  const cases = [
    (data) => { data.wealth_sek_minor = '1.5'; },
    (data) => { data.wealth_sek_minor = 1200; },
    (data) => { data.confirmed_withdrawals_sek_minor = '-1'; },
    (data) => { data.latest_elapsed_month = '2026-13'; },
    (data) => { data.rules[0].track = 'gambling'; },
    (data) => { data.rules[0].earned_at = 'yesterday'; },
    (data) => { data.rules.push(data.rules[0]); },
    (data) => { data.next_lifestyle_id = 'moon-base'; },
    (data) => { data.lifestyle_id = 'moon-base'; },
    (data) => { data.history[0].transition = 'granted'; },
    (data) => { data.history[0].basis = null; },
    (data) => { delete data.history; },
  ];
  for (const change of cases) {
    const data = clone();
    change(data);
    assert.throws(() => lifeFrom(data), /invalid|inconsistent/);
  }
  assert.throws(() => lifeFrom(null));
});

test('a zero-income character starts in the basic room', () => {
  const data = clone();
  data.wealth_sek_minor = '0';
  data.latest_month_qualifying_profit_sek_minor = null;
  data.lifestyle_id = data.lifestyle_asset = 'cramped-apartment';
  data.next_lifestyle_id = 'better-furniture';
  data.history = [];
  for (const rule of data.rules) {
    rule.earned_at = null;
    rule.progress = '0';
  }
  const view = lifeView(lifeFrom(data));
  assert.deepEqual(view.lifestyle, { id: 'cramped-apartment', asset: 'cramped-apartment', level: 0, title: 'Cramped apartment' });
  assert.equal(view.next.title, 'Better furniture');
  assert.equal(view.next.requirement, `${kr(300)} cumulative verified wealth`);
  assert.deepEqual(view.next.meters.map(({ fraction }) => fraction), [0]);
  assert.equal(view.reality.latestProfit, null);
  assert.equal(view.reality.belowHome, false);
  assert.equal(view.history.length, 0);
});

test('shows current results apart from homes and trophies that stay unlocked', () => {
  const view = lifeView(syntheticLife);
  assert.equal(view.lifestyle.title, 'Improved workstation');
  assert.equal(view.lifestyle.level, 2);
  assert.equal(view.reality.wealth, kr(1200));
  assert.equal(view.reality.latestProfit, `−${kr(450)}`);
  assert.equal(view.reality.streak, 0);
  assert.equal(view.reality.belowHome, true);
  assert.deepEqual(view.homes.slice(0, 4).map(({ title, earnedAt }) => [title, !!earnedAt]), [
    ['Cramped apartment', false], ['Better furniture', true], ['Improved workstation', true], ['Upgraded office', false],
  ]);
  assert.equal(view.tracks.find(({ track }) => track === 'wealth').items[0].earnedAt, '2026-08-04T06:00:00.000000Z');
  assert.equal(view.next.requirement,
    `${kr(900)} qualifying profit in each of 3 consecutive closed months, and ${kr(2700)} cumulative verified wealth`);
  assert.deepEqual(view.next.meters, [
    { label: 'Qualifying closed months', value: '0 of 3', fraction: 0 },
    { label: 'Cumulative wealth', value: `${kr(1200)} of ${kr(2700)}`, fraction: 0.444 },
  ]);
  assert.deepEqual(view.history.map(({ title }) => title), ['Improved workstation', 'Better furniture', 'First Blood']);
  assert.match(view.history[0].detail, /^Evidence through October 2026 · recorded /);
});

test('labels a correction’s revocation and states each reward requirement', () => {
  const data = clone();
  data.history.push({ ...data.history[2], event_id: '00000000-0000-4000-8000-000000000194',
    transition: 'revoked', previous_event_id: data.history[2].event_id });
  assert.equal(lifeView(data).history[0].transition, 'Revoked after correction');
  const rule = (id) => data.rules.find((item) => item.id === id);
  assert.equal(requirement(rule('payday')), 'First confirmed personal withdrawal');
  assert.equal(requirement(rule('treat-yourself')), 'Complete a personal Treasury goal');
  assert.equal(requirement(rule('the-new-machine')), `Complete the ${kr(30000)} Treasury goal`);
  assert.equal(requirement(rule('the-machines-pay-rent')), `${kr(900)} qualifying profit in each of 3 consecutive closed months`);
  assert.equal(requirement(rule('diversification')), '3 independently profitable projects in one closed month');
  assert.deepEqual(meters(rule('the-machines-pay-rent')).map(({ label }) => label), ['Qualifying closed months']);
});

test('formats minor units exactly without float drift', () => {
  assert.equal(sekMinor('10000000000'), kr(100_000_000));
  assert.equal(sekMinor('12345'), kr(123.45));
  assert.equal(sekMinor('-1'), `−${kr(0.01)}`);
  assert.equal(sekMinor(0n), kr(0));
});

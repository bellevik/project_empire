import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {routeTask, routingPolicyVersion} from './routing.ts';

const eligible = {available: true, quality: 1, latencyMs: 5, localMemoryMiB: 8};
const fixtureFile = new URL('../../tasks/fixtures/intelligence-smoke.json', import.meta.url);

test('routes the synthetic English and Swedish routing fixtures', () => {
  const fixtures = JSON.parse(readFileSync(fixtureFile, 'utf8'));
  const cases = fixtures.cases.filter(({family}: {family: string}) => family === 'routing');
  assert.equal(fixtures.synthetic, true);
  assert.equal(cases.length, 2);
  for (const {id, task_type, expected} of cases) {
    const route = routeTask(task_type, {script: eligible, 'remote-agent': eligible});
    assert.equal(route.kind === 'selected' ? route.provider : route.kind, expected, id);
    assert.equal(route.policyVersion, routingPolicyVersion);
  }
});

test('picks the lowest eligible tier regardless of observation order', () => {
  const first = routeTask('logs.severity', {'local-encoder': eligible, rules: eligible});
  const second = routeTask('logs.severity', {rules: eligible, 'local-encoder': eligible});
  assert.deepEqual(first, second);
  assert.deepEqual(first, {
    kind: 'selected', policyVersion: routingPolicyVersion, risk: 'advisory', provider: 'rules',
  });
});

test('uses the next allowlisted candidate when the first misses a policy limit', () => {
  const rejected = [
    {available: false},
    {quality: 0.5},
    {quality: Number.NaN},
    {quality: 2},
    {latencyMs: 501},
    {localMemoryMiB: 1025},
    {localMemoryMiB: -1},
  ];
  for (const overrides of rejected) {
    const route = routeTask('logs.severity', {
      rules: {...eligible, ...overrides},
      'local-encoder': eligible,
    });
    assert.equal(route.kind === 'selected' && route.provider, 'local-encoder');
  }
});

test('routine tasks defer when the remote agent is the only available provider', () => {
  const tasks = ['ledger.sum', 'logs.severity', 'research.relevance', 'research.duplicate', 'actions.triage'];
  for (const taskType of tasks) {
    assert.deepEqual(routeTask(taskType, {'remote-agent': eligible}, {manualAgent: true}), {
      kind: 'defer', policyVersion: routingPolicyVersion, reason: 'no_eligible_provider',
    }, taskType);
  }
});

test('complex implementation selects the remote agent only with manual opt-in and availability', () => {
  const taskType = 'implementation.complex';
  assert.equal(routeTask(taskType, {'remote-agent': eligible}).kind, 'defer');
  assert.equal(routeTask(taskType, {}, {manualAgent: true}).kind, 'defer');
  const route = routeTask(taskType, {'remote-agent': eligible}, {manualAgent: true});
  assert.equal(route.kind === 'selected' && route.provider, 'remote-agent');
});

test('unknown or forbidden action types do not select even an available provider', () => {
  for (const taskType of ['unknown', '__proto__', 'broker.place_order', 'treasury.transfer']) {
    assert.deepEqual(routeTask(taskType, {script: eligible, 'remote-agent': eligible}, {manualAgent: true}), {
      kind: 'defer', policyVersion: routingPolicyVersion, reason: 'unknown_task',
    }, taskType);
  }
});

test('exhausted manual agent quota defers without substituting another provider', () => {
  const observations = {'remote-agent': eligible, rules: eligible, 'local-encoder': eligible};
  const options = {manualAgent: true, agentQuotaAvailable: false};
  assert.deepEqual(routeTask('implementation.complex', observations, options), {
    kind: 'defer', policyVersion: routingPolicyVersion, reason: 'agent_quota_exhausted',
  });
  assert.equal(routeTask('logs.severity', observations, options).kind, 'selected');
});

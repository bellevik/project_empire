import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  actionsFrom, approvalMessage, approvalReason, canApprove, canComplete, canDecide, completionFrom, deferUntil, formatAmount,
  renewalMessage,
} from './core-actions.ts';
import { approvalMessage as coreApprovalMessage, renewalMessage as coreRenewalMessage } from '../../packages/core/mobile.ts';

const now = Date.parse('2026-12-15T12:00:00Z');
const action = {
  action_id: '11111111-1111-4111-8111-111111111111', project_id: 'fixture', title: 'Approve a synthetic spend',
  reason: 'Synthetic', instructions: 'Synthetic', evidence_references: ['synthetic:fixture'], estimated_minutes: 2,
  risk: 'high', amount: { amount_minor: '12550', currency: 'SEK' }, deadline_at: '2026-12-17T12:00:00Z',
  approval: { scope: 'Synthetic scope', expires_at: '2026-12-15T12:30:00Z' }, status: 'pending',
  external_host: null, external_url: null, source_event_id: 'not kept',
};
const list = { captured_at: '2026-12-15T12:00:00Z', approvals: true, actions: [action] };

test('signs exactly the bytes Core verifies', () => {
  const args = ['challenge', action.action_id, '22222222-2222-4222-8222-222222222222'];
  assert.equal(Buffer.from(approvalMessage(...args), 'utf8').equals(coreApprovalMessage(...args)), true);
});

test('signs exactly the renewal bytes Core verifies (P05-05)', () => {
  const challenge = 'A'.repeat(43);
  assert.equal(Buffer.from(renewalMessage(challenge), 'utf8').equals(coreRenewalMessage(challenge)), true);
  assert.notEqual(renewalMessage(challenge), approvalMessage(challenge, action.action_id, action.action_id));
});

test('keeps only contract fields and rejects malformed actions', () => {
  const parsed = actionsFrom(list);
  assert.equal('source_event_id' in parsed.actions[0], false);
  assert.equal(parsed.actions[0].amount.amount_minor, '12550');
  for (const change of [{ action_id: 'x' }, { risk: 'extreme' }, { status: 'completed' }, { amount: { amount_minor: '1.5', currency: 'SEK' } },
    { approval: { scope: '' , expires_at: 'soon' } }, { external_url: 'http://example.com' }, { evidence_references: [1] }]) {
    assert.throws(() => actionsFrom({ ...list, actions: [{ ...action, ...change }] }));
  }
  assert.throws(() => actionsFrom({ ...list, approvals: 'yes' }));
});

test('accepts Core items without a project and treats older Cores as project items', () => {
  const drift = { ...action, source: 'core', project_id: null, amount: null, approval: null,
    title: 'Review gateway model drift: error triage' };
  const [core, older] = actionsFrom({ ...list, actions: [drift, action] }).actions;
  assert.deepEqual([core.source, core.project_id], ['core', null]);
  assert.deepEqual([older.source, older.project_id], ['project', 'fixture']);
  assert.equal(canApprove(core, now), false);
  for (const change of [{ source: 'core', project_id: 'fixture' }, { source: 'project', project_id: null },
    { source: 'someone', project_id: null }, { project_id: null }]) {
    assert.throws(() => actionsFrom({ ...list, actions: [{ ...action, ...change }] }));
  }
});

test('names the action and amount in the Touch ID prompt', () => {
  assert.equal(formatAmount(action.amount).replace(/\s/g, ' '), '125,50 kr');
  assert.match(approvalReason(action), /^Approve “Approve a synthetic spend” for 125,50\skr$/);
  assert.equal(approvalReason({ ...action, amount: null, title: 'x'.repeat(80) }).length, 'Approve “”'.length + 60);
});

test('enables decisions only inside the deadline and approval window', () => {
  assert.equal(canApprove(action, now), true);
  assert.equal(canApprove(action, Date.parse(action.approval.expires_at)), false);
  assert.equal(canApprove({ ...action, approval: null }, now), false);
  assert.equal(canApprove({ ...action, status: 'approved' }, now), false);
  assert.equal(canDecide({ ...action, status: 'approval_expired' }, now), false);
  assert.equal(canDecide(action, Date.parse(action.deadline_at)), false);
  assert.equal(deferUntil(action, now), '2026-12-16T12:00:00.000Z');
  assert.equal(deferUntil({ ...action, deadline_at: '2026-12-16T11:00:00Z' }, now), undefined);
});

test('allows completion of any open action before its deadline', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const action = { status: 'pending', deadline_at: '2026-12-20T12:00:00Z' };
  for (const status of ['pending', 'deferred', 'research_requested', 'approved', 'approval_expired']) {
    assert.equal(canComplete({ ...action, status }, now), true, status);
  }
  assert.equal(canComplete({ ...action, status: 'completed' }, now), false);
  assert.equal(canComplete(action, Date.parse(action.deadline_at)), false);
});

test('checks the completion entry as Core does', () => {
  assert.deepEqual(completionFrom('  Receipt 4711 ', ''), { completion_evidence_reference: 'Receipt 4711' });
  assert.deepEqual(completionFrom('Receipt 4711', ' 12 '), { completion_evidence_reference: 'Receipt 4711', actual_minutes: 12 });
  for (const [reference, minutes] of [['', ''], ['   ', '5'], ['x'.repeat(257), ''], ['two\nlines', ''],
    ['Receipt', '0'], ['Receipt', '1441'], ['Receipt', '2.5'], ['Receipt', 'ten']]) {
    assert.ok('error' in completionFrom(reference, minutes), JSON.stringify([reference, minutes]));
  }
});

test('formats whole and fractional amounts', () => {
  const plain = (amount_minor) => formatAmount({ amount_minor, currency: 'SEK' }).replace(/\s/g, ' ');
  assert.deepEqual(['0', '100', '12500', '5', '12550'].map(plain), ['0 kr', '1 kr', '125 kr', '0,05 kr', '125,50 kr']);
});

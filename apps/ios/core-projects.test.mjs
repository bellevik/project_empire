import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  changeReason, liveProjectsFrom, projectChangeMessage, projectIdFrom, registrationFrom, registrationOperation,
  removalOperation, removalPreviewFrom, removalSummary,
} from './core-projects.ts';

// Shaped like Core's GET /v1/mobile/projects in packages/core/project-changes.test.ts.
const response = {
  captured_at: '2027-01-02T10:00:00.000Z', changes: true, projects: [
    { id: 'epoch-hop', name: 'Epoch Hop', kind: 'game', link: null, status: 'archived',
      removal: { outcome: 'archive', removable: false, reason: 'project_already_archived' } },
    { id: 'word-loom', name: 'Word Loom', kind: 'app', link: 'https://github.com/example/word-loom', status: 'active',
      removal: { outcome: 'delete', removable: true, reason: null } },
    { id: 'legacy', name: 'Legacy', kind: null, link: null, status: 'paused',
      removal: { outcome: 'archive', removable: true, reason: null } },
  ],
};
const history = { ledger_entries: 0, commands: 0, credentials: 0, transitions: 0, reports: 0, actions: 0, audit_events: 0 };

test('the project list keeps Core values and rejects anything else', () => {
  assert.deepEqual(liveProjectsFrom(response), response);
  for (const broken of [
    { ...response, changes: 'yes' },
    { ...response, projects: [{ ...response.projects[0], kind: 'casino' }] },
    { ...response, projects: [{ ...response.projects[0], link: 'http://example.com' }] },
    { ...response, projects: [{ ...response.projects[0], id: 'Epoch Hop' }] },
    { ...response, projects: [{ ...response.projects[0], removal: { outcome: 'erase', removable: true, reason: null } }] },
  ]) {
    assert.throws(() => liveProjectsFrom(broken));
  }
});

test('a registration is checked as Core checks it before Touch ID', () => {
  assert.equal(projectIdFrom('  Pour Tönes: Deluxe! '), 'pour-tones-deluxe');
  assert.equal(projectIdFrom('***'), '');
  assert.deepEqual(registrationFrom({ name: ' Pour Tones ', id: 'pour-tones', kind: 'game', link: ' ' }),
    { id: 'pour-tones', name: 'Pour Tones', kind: 'game' });
  assert.deepEqual(registrationFrom({ name: 'Pour Tones', id: 'pour-tones', kind: 'game',
    link: 'https://apps.apple.com/app/id123' }),
  { id: 'pour-tones', name: 'Pour Tones', kind: 'game', link: 'https://apps.apple.com/app/id123' });
  for (const draft of [
    { name: '', id: 'a', kind: 'game', link: '' },
    { name: 'A', id: 'Bad Id', kind: 'game', link: '' },
    { name: 'A', id: 'a--b', kind: 'game', link: '' },
    { name: 'A', id: 'a', link: '' },
    { name: 'A', id: 'a', kind: 'game', link: 'http://example.com' },
    { name: 'A', id: 'a', kind: 'game', link: 'https://user:pw@example.com' },
    { name: 'A', id: 'a', kind: 'game', link: 'https://localhost/x' },
  ]) {
    assert.ok('error' in registrationFrom(draft), JSON.stringify(draft));
  }
});

test('the signed message matches Core byte for byte', () => {
  const registration = { id: 'word-loom', name: 'Word "Loom"', kind: 'app' };
  assert.equal(projectChangeMessage('c', 'x', registrationOperation(registration)),
    'empire-mobile-project-v1\nc\nx\n["register","word-loom","Word \\"Loom\\"","app",null]');
  assert.equal(projectChangeMessage('c', 'x', removalOperation('word-loom', 'archive')),
    'empire-mobile-project-v1\nc\nx\n["remove","word-loom","archive"]');
});

test('the confirmation says whether removal deletes or archives', () => {
  const base = { project_id: 'word-loom', name: 'Word Loom', state: 'active', removable: true, reason: null };
  const deletion = removalPreviewFrom({ ...base, outcome: 'delete', history });
  assert.match(removalSummary(deletion), /^Deletes Word Loom\./);
  assert.equal(changeReason({ remove: deletion }), 'Delete “Word Loom”');
  const archive = removalPreviewFrom({ ...base, outcome: 'archive', history: { ...history, ledger_entries: 2, credentials: 1 } });
  assert.equal(removalSummary(archive),
    'Stops and archives Word Loom. It has history, so it stays listed as archived with 2 ledger entries, 1 credential.');
  assert.equal(changeReason({ remove: archive }), 'Archive “Word Loom”');
  assert.match(removalSummary({ ...archive, removable: false, reason: 'project_already_archived' }), /already archived/);
  assert.throws(() => removalPreviewFrom({ ...base, outcome: 'archive', history: { ...history, reports: -1 } }));
});

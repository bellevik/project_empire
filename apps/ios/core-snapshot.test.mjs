import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatCoreCapture, parseSnapshot, serializeSnapshot } from './core-snapshot.ts';

const origin = 'https://mac.example.ts.net';
const normalize = (value) => value.toLowerCase();
const dashboard = {
  captured_at: '2026-12-15T10:51:53.449Z',
  core_status: 'reachable',
  projects: Array.from({ length: 60 }, (_, index) => ({
    id: `project-${index}`, name: `Årsprojekt ${index}`, status: 'active', operator_token: 'unexpected',
  })),
};

test('preserves the server timestamp and project data without storing extra fields', () => {
  const saved = serializeSnapshot({ origin, dashboard });
  assert.ok(Buffer.byteLength(saved) > 2048);
  assert.equal(saved.includes('operator_token'), false);
  const restored = parseSnapshot(saved, normalize);
  assert.deepEqual(restored, {
    origin,
    dashboard: { ...dashboard, projects: dashboard.projects.map(({ id, name, status }) => ({ id, name, status })) },
  });
  assert.equal(formatCoreCapture(restored.dashboard.captured_at), formatCoreCapture(dashboard.captured_at));
});

test('ignores malformed snapshots and unsupported versions', () => {
  const saved = JSON.parse(serializeSnapshot({ origin, dashboard }));
  for (const payload of [
    '{',
    JSON.stringify({ ...saved, version: 6 }),
    JSON.stringify({ ...saved, origin: origin.toUpperCase() }),
    JSON.stringify({ ...saved, dashboard: { ...dashboard, captured_at: 'invalid' } }),
    JSON.stringify({ ...saved, dashboard: { ...dashboard, projects: [null] } }),
  ]) {
    assert.equal(parseSnapshot(payload, normalize), undefined);
  }
});

test('keeps Core’s Life progression and its own timestamp for offline relaunch', async () => {
  const { syntheticLife } = await import('./life-fixture.ts');
  const life = { captured_at: '2026-12-15T10:52:01.000Z', progression: { ...syntheticLife, operator_note: 'unexpected' } };
  const saved = serializeSnapshot({ origin, dashboard, life });
  assert.equal(saved.includes('operator_note'), false);
  const restored = parseSnapshot(saved, normalize);
  assert.deepEqual(restored.life, { captured_at: life.captured_at, progression: syntheticLife });
  const v1 = JSON.stringify({ version: 1, origin, dashboard });
  assert.equal(parseSnapshot(v1, normalize).life, undefined);
  const damaged = JSON.parse(saved);
  damaged.life.progression.wealth_sek_minor = '12.5';
  assert.equal(parseSnapshot(JSON.stringify(damaged), normalize), undefined);
  assert.equal(parseSnapshot(JSON.stringify({ ...JSON.parse(saved), life: null }), normalize).life, undefined);
});

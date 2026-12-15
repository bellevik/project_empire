import assert from 'node:assert/strict';
import test from 'node:test';

import { restorePreview, setPreviewOffline } from './snapshot-cache.ts';

test('restores the saved offline example and can return to the current example', async () => {
  const values = new Map();
  const storage = {
    async getItem(key) { return values.get(key) ?? null; },
    async setItem(key, value) { values.set(key, value); },
  };

  assert.deepEqual(await restorePreview(storage), { offline: false, storageUnavailable: false });
  await setPreviewOffline(storage, true);
  assert.deepEqual(await restorePreview(storage), { offline: true, storageUnavailable: false });
  await setPreviewOffline(storage, false);
  assert.deepEqual(await restorePreview(storage), { offline: false, storageUnavailable: false });
});

test('rejects a malformed record and an offline record from a different fixture revision', async () => {
  for (const value of ['{', 'null', '{"revision":"previous-fixture","offline":true}']) {
    const result = await restorePreview({
      async getItem() { return value; },
      async setItem() { assert.fail('restore should only read'); },
    });
    assert.deepEqual(result, { offline: false, storageUnavailable: false });
  }
});

test('reports failed storage and allows an in-memory offline view', async () => {
  const storage = {
    async getItem() { throw new Error('Storage unavailable'); },
    async setItem() { throw new Error('Storage unavailable'); },
  };
  assert.deepEqual(await restorePreview(storage), { offline: false, storageUnavailable: true });
  assert.deepEqual(await setPreviewOffline(storage, true), { offline: true, storageUnavailable: true });
});

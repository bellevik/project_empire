import { syntheticSnapshot } from './snapshot.ts';

const cacheKey = 'empire.synthetic-dashboard.v1';

type Storage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

type PreviewState = {
  offline: boolean;
  storageUnavailable: boolean;
};

function isOfflineRecord(value: string | null): boolean {
  if (value === null) return false;

  try {
    const record = JSON.parse(value);
    return record?.revision === syntheticSnapshot.revision && record.offline === true;
  } catch {
    return false;
  }
}

export async function restorePreview(storage: Storage): Promise<PreviewState> {
  try {
    const value = await storage.getItem(cacheKey);
    return { offline: isOfflineRecord(value), storageUnavailable: false };
  } catch {
    return { offline: false, storageUnavailable: true };
  }
}

export async function setPreviewOffline(storage: Storage, offline: boolean): Promise<PreviewState> {
  try {
    // The sample data travels with the app. Persist its revision and the mode used to open it.
    await storage.setItem(cacheKey, JSON.stringify({ revision: syntheticSnapshot.revision, offline }));
    return { offline, storageUnavailable: false };
  } catch {
    return { offline, storageUnavailable: true };
  }
}

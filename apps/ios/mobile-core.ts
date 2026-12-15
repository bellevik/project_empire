import { fetch } from 'expo/fetch';
import { useNetworkState } from 'expo-network';
import * as SecureStore from 'expo-secure-store';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { coreSnapshot as snapshotFile } from './core-unlock';
import { dashboardFrom, parseSnapshot, serializeSnapshot } from './core-snapshot';
import type { SavedSnapshot } from './core-snapshot';

type Session = { origin: string; token: string; expires_at: string };
const key = 'empire-core-session-v1';
const keychainOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const credential = /^[A-Za-z0-9_-]{43}$/;
const privateHost = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2}ts\.net$/;

function coreOrigin(input: string) {
  const host = input.trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '');
  if (!privateHost.test(host)) throw new Error('Enter the private Tailscale HTTPS hostname.');
  return `https://${host}`;
}

class SessionRejected extends Error {}

async function request(origin: string, route: 'session' | 'dashboard', method: 'POST' | 'GET' | 'DELETE',
  lifetime: AbortSignal, options: { code?: string; token?: string } = {}) {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.code) headers['Content-Type'] = 'application/json';
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (lifetime.aborted) abort();
  else lifetime.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(`${origin}/v1/mobile/${route}`, {
      method, headers, body: options.code ? JSON.stringify({ code: options.code }) : undefined,
      redirect: 'error', credentials: 'omit', signal: controller.signal,
    });
    if (response.status === 401) throw new SessionRejected();
    if (!response.ok) throw new Error('Core is unavailable.');
    return response.status === 204 ? undefined : await response.json();
  } finally {
    clearTimeout(timeout);
    lifetime.removeEventListener('abort', abort);
  }
}

function sessionFrom(origin: string, value: unknown): Session {
  const data = value as Partial<Session> | null;
  if (!data || typeof data.token !== 'string' || !credential.test(data.token) ||
      typeof data.expires_at !== 'string' || !(Date.parse(data.expires_at) > Date.now())) {
    throw new Error('Core returned an invalid session.');
  }
  return { origin, token: data.token, expires_at: data.expires_at };
}

export function useMobileCore() {
  const [lifetime] = useState(() => new AbortController());
  useEffect(() => () => lifetime.abort(), [lifetime]);
  const session = useRef<Session | undefined>(undefined);
  const savedOrigin = useRef<string | undefined>(undefined);
  const inFlight = useRef(false);
  const { isConnected } = useNetworkState();
  const offline = isConnected === false;
  const [expiresAt, setExpiresAt] = useState<string>();
  const [snapshot, setSnapshot] = useState<SavedSnapshot>();
  const [fresh, setFresh] = useState(false);
  const [unreachable, setUnreachable] = useState(false);
  const [storageMessage, setStorageMessage] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(true);

  const forgetSession = useCallback(async () => {
    session.current = undefined;
    setExpiresAt(undefined);
    setFresh(false);
    await SecureStore.deleteItemAsync(key, keychainOptions);
  }, []);

  const clearSnapshot = useCallback(async () => {
    savedOrigin.current = undefined;
    setSnapshot(undefined);
    setFresh(false);
    setStorageMessage('');
    await snapshotFile?.clear();
  }, []);

  const revokeLocally = useCallback(async () => {
    const cleanup = await Promise.allSettled([clearSnapshot(), forgetSession()]);
    if (cleanup.some(({ status }) => status === 'rejected')) {
      setStorageMessage('Could not clear all local Core data. Try clearing the saved snapshot in Settings.');
    }
  }, [clearSnapshot, forgetSession]);

  const run = useCallback(async (action: () => Promise<void>, fallback: string) => {
    if (lifetime.signal.aborted || inFlight.current) return;
    inFlight.current = true;
    setMessage('');
    setBusy(true);
    try {
      if (await snapshotFile?.isUnlocked() && !lifetime.signal.aborted) await action();
    } catch (error) {
      if (lifetime.signal.aborted) return;
      if (error instanceof SessionRejected) {
        await revokeLocally();
        setMessage('Core rejected this session. Pair again on the Mac.');
      } else {
        setMessage(fallback);
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [lifetime, revokeLocally]);

  const read = useCallback(async (current: Session) => {
    if (Date.parse(current.expires_at) <= Date.now()) {
      await forgetSession();
      return;
    }
    let dashboard;
    try {
      dashboard = dashboardFrom(await request(current.origin, 'dashboard', 'GET', lifetime.signal, { token: current.token }));
    } catch (error) {
      setFresh(false);
      setUnreachable(true);
      throw error;
    }
    if (session.current !== current || lifetime.signal.aborted) return;
    const next = { origin: current.origin, dashboard };
    savedOrigin.current = next.origin;
    setSnapshot(next);
    setUnreachable(false);
    setFresh(true);
    try {
      if (!snapshotFile) throw new Error('Snapshot storage unavailable');
      await snapshotFile.write(serializeSnapshot(next));
      setStorageMessage('');
    } catch {
      setStorageMessage('This snapshot could not be saved for offline relaunch.');
    }
  }, [forgetSession, lifetime]);

  const restoreSnapshot = useCallback(async () => {
    try {
      const payload = await snapshotFile?.read();
      const restored = payload ? parseSnapshot(payload, coreOrigin) : undefined;
      if (payload && !restored) await clearSnapshot();
      if (restored) {
        savedOrigin.current = restored.origin;
        setSnapshot(restored);
      }
    } catch {
      setStorageMessage('Could not load the saved Core snapshot.');
    }
  }, [clearSnapshot]);

  const networkRef = useRef(offline);
  useEffect(() => {
    networkRef.current = offline;
    if (offline) setFresh(false);
  }, [offline]);

  useEffect(() => {
    void run(async () => {
      await restoreSnapshot();
      if (lifetime.signal.aborted) return;
      const saved = await SecureStore.getItemAsync(key, keychainOptions);
      if (!saved || lifetime.signal.aborted) return;
      let restored: Session;
      try {
        const data = JSON.parse(saved);
        restored = sessionFrom(coreOrigin(data.origin), data);
      } catch {
        await forgetSession();
        return;
      }
      if (savedOrigin.current && savedOrigin.current !== restored.origin) await clearSnapshot();
      session.current = restored;
      setExpiresAt(restored.expires_at);
      if (!networkRef.current) await read(restored);
    }, 'Could not restore a live Core dashboard.');
  }, [clearSnapshot, forgetSession, lifetime, read, restoreSnapshot, run]);

  const refresh = useCallback(() => run(async () => {
    if (session.current && !networkRef.current) await read(session.current);
  }, 'Core is unreachable. Check your private connection and refresh.'), [read, run]);

  const wasOffline = useRef(offline);
  useEffect(() => {
    if (wasOffline.current && !offline) void refresh();
    wasOffline.current = offline;
  }, [offline, refresh]);

  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(() => {
      void forgetSession().catch(() => undefined);
      setMessage('The Core session expired. Pair again on the Mac.');
    }, Math.max(0, Date.parse(expiresAt) - Date.now()));
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => { clearTimeout(timer); subscription.remove(); };
  }, [expiresAt, forgetSession, refresh]);

  function connect(host: string, code: string) {
    const trimmed = code.trim();
    let origin: string;
    try {
      origin = coreOrigin(host);
    } catch {
      setMessage('Enter the private Tailscale HTTPS hostname.');
      return;
    }
    if (!credential.test(trimmed)) {
      setMessage('Paste the pairing code from the Mac.');
      return;
    }
    return run(async () => {
      let result: unknown;
      try {
        result = await request(origin, 'session', 'POST', lifetime.signal, { code: trimmed });
      } catch (error) {
        if (!(error instanceof SessionRejected)) throw error;
        setMessage('That pairing code is invalid or expired. Issue a new code on the Mac.');
        return;
      }
      if (lifetime.signal.aborted) return;
      const current = sessionFrom(origin, result);
      try {
        if (savedOrigin.current && savedOrigin.current !== origin) await clearSnapshot();
        await SecureStore.setItemAsync(key, JSON.stringify(current), keychainOptions);
      } catch (error) {
        await request(origin, 'session', 'DELETE', lifetime.signal, { token: current.token }).catch(() => undefined);
        throw error;
      }
      if (lifetime.signal.aborted) return;
      session.current = current;
      setExpiresAt(current.expires_at);
      await read(current);
    }, 'Could not connect to Core. Check the private connection and issue a new code if needed.');
  }

  function disconnect() {
    return run(async () => {
      const current = session.current;
      if (current) await request(current.origin, 'session', 'DELETE', lifetime.signal, { token: current.token });
      await revokeLocally();
      setMessage('The Core session was revoked.');
    }, 'Could not revoke the session. Retry here or revoke it on the Mac.');
  }

  const status: 'offline' | 'live' | 'saved' = offline || unreachable ? 'offline' : fresh ? 'live' : 'saved';
  return {
    dashboard: snapshot?.dashboard, status, expiresAt, busy, message, storageMessage,
    connect, disconnect, refresh, offline,
    removeSnapshot: () => run(clearSnapshot, 'Could not clear the saved Core snapshot.'),
  };
}

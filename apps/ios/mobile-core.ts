import { fetch } from 'expo/fetch';
import * as SecureStore from 'expo-secure-store';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

type Session = { origin: string; token: string; expires_at: string };
export type LiveDashboard = {
  captured_at: string;
  core_status: 'reachable';
  projects: { id: string; name: string; status: string }[];
};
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
  options: { code?: string; token?: string } = {}) {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.code) headers['Content-Type'] = 'application/json';
  const controller = new AbortController();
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

function dashboardFrom(value: unknown): LiveDashboard {
  const data = value as Partial<LiveDashboard> | null;
  if (!data || data.core_status !== 'reachable' || typeof data.captured_at !== 'string' ||
      !Number.isFinite(Date.parse(data.captured_at)) || !Array.isArray(data.projects) ||
      !data.projects.every((item) => item && typeof item.id === 'string' &&
        typeof item.name === 'string' && typeof item.status === 'string')) {
    throw new Error('Core returned an invalid dashboard.');
  }
  return { captured_at: data.captured_at, core_status: data.core_status, projects: data.projects };
}

export function useMobileCore() {
  const supported = Platform.OS === 'ios';
  const session = useRef<Session | undefined>(undefined);
  const inFlight = useRef(false);
  const [expiresAt, setExpiresAt] = useState<string>();
  const [dashboard, setDashboard] = useState<LiveDashboard>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(supported);

  const forget = useCallback(async () => {
    session.current = undefined;
    setExpiresAt(undefined);
    setDashboard(undefined);
    await SecureStore.deleteItemAsync(key, keychainOptions);
  }, []);

  const run = useCallback(async (action: () => Promise<void>, fallback: string) => {
    if (!supported || inFlight.current) return;
    inFlight.current = true;
    setMessage('');
    setBusy(true);
    try {
      await action();
    } catch (error) {
      setDashboard(undefined);
      if (error instanceof SessionRejected) {
        await forget().catch(() => undefined);
        setMessage('Core rejected this session. Pair again on the Mac.');
      } else {
        setMessage(fallback);
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [forget, supported]);

  const read = useCallback(async (current: Session) => {
    if (Date.parse(current.expires_at) <= Date.now()) throw new SessionRejected();
    const data = dashboardFrom(await request(current.origin, 'dashboard', 'GET', { token: current.token }));
    if (session.current !== current || Date.parse(current.expires_at) <= Date.now()) return;
    setDashboard(data);
  }, []);

  useEffect(() => {
    void run(async () => {
      const saved = await SecureStore.getItemAsync(key, keychainOptions);
      if (!saved) return;
      let restored: Session;
      try {
        const data = JSON.parse(saved);
        restored = sessionFrom(coreOrigin(data.origin), data);
      } catch {
        await forget();
        return;
      }
      session.current = restored;
      setExpiresAt(restored.expires_at);
      await read(restored);
    }, 'Could not restore a live Core dashboard.');
  }, [forget, read, run]);

  const refresh = useCallback(() => run(async () => {
    if (session.current) await read(session.current);
  }, 'Core is unreachable. Check your private connection and refresh.'), [read, run]);

  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(() => {
      void forget().catch(() => undefined);
      setMessage('The Core session expired. Pair again on the Mac.');
    }, Math.max(0, Date.parse(expiresAt) - Date.now()));
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => { clearTimeout(timer); subscription.remove(); };
  }, [expiresAt, forget, refresh]);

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
        result = await request(origin, 'session', 'POST', { code: trimmed });
      } catch (error) {
        if (!(error instanceof SessionRejected)) throw error;
        setMessage('That pairing code is invalid or expired. Issue a new code on the Mac.');
        return;
      }
      const current = sessionFrom(origin, result);
      try {
        await SecureStore.setItemAsync(key, JSON.stringify(current), keychainOptions);
      } catch (error) {
        await request(origin, 'session', 'DELETE', { token: current.token }).catch(() => undefined);
        throw error;
      }
      session.current = current;
      setExpiresAt(current.expires_at);
      await read(current);
    }, 'Could not connect to Core. Check the private connection and issue a new code if needed.');
  }

  function disconnect() {
    setDashboard(undefined);
    return run(async () => {
      const current = session.current;
      if (current) await request(current.origin, 'session', 'DELETE', { token: current.token });
      await forget();
      setMessage('The Core session was revoked.');
    }, 'Could not revoke the session. Retry here or revoke it on the Mac.');
  }

  return { supported, dashboard, expiresAt, busy, message, connect, disconnect, refresh };
}

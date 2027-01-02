import { fetch } from 'expo/fetch';
import { useNetworkState } from 'expo-network';
import * as SecureStore from 'expo-secure-store';
import { useCallback, useEffect, useRef, useState } from 'react';
import { requireOptionalNativeModule } from 'expo';
import { AppState, Platform } from 'react-native';
import { actionsFrom, approvalMessage, approvalReason, decisionErrors, deferUntil, renewalMessage } from './core-actions';
import type { ActionList, Completion, Decision, MobileAction } from './core-actions';
import { coreSnapshot as snapshotFile } from './core-unlock';
import { dashboardFrom, liveLifeFrom, parseSnapshot, serializeSnapshot } from './core-snapshot';
import type { SavedSnapshot } from './core-snapshot';
import { liveLedgerFrom, liveTreasuryFrom } from './core-finance';
import { liveIntelligenceFrom } from './core-intelligence';
import { liveProposalsFrom, proposalErrors } from './core-proposals';
import type { LiveProposals, Proposal } from './core-proposals';
import { liveResearchFrom, reviewErrors } from './core-research';
import {
  changeReason, liveProjectsFrom, projectChangeMessage, projectErrors, registrationOperation, removalOperation,
  removalPreviewFrom,
} from './core-projects';
import type { LiveProjects, Project, Registration, RemovalPreview } from './core-projects';
import type { LiveResearch, ResearchItem } from './core-research';

type Session = { origin: string; token: string; expires_at: string; approvals: boolean };
type SignResult = { status: 'signed'; signature: string } |
  { status: 'busy' | 'unavailable' | 'cancelled' | 'failed' | 'key_invalid' };
const approvalKey = Platform.OS === 'ios' ? requireOptionalNativeModule<{
  createKey(): Promise<string | null>;
  deleteKey(): Promise<void>;
  randomUUID(): Promise<string>;
  sign(message: string, reason: string): Promise<SignResult>;
}>('CoreApproval') : null;
type PushRegistration = { status: 'registered' | 'denied' | 'failed'; token?: string };
const corePush = Platform.OS === 'ios' ? requireOptionalNativeModule<{
  register(): Promise<PushRegistration>;
  takeOpenedAction(): string | null;
  addListener(event: 'onOpenAction', listener: () => void): { remove(): void };
}>('CorePush') : null;
const deviceToken = /^(?:[0-9a-f]{2}){32,100}$/;
const actionId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export type PushStatus = 'registered' | 'denied' | 'failed' | 'unavailable';

/** Calls onOpen with the action a tapped notification names, including one that launched the app. */
export function useNotificationTaps(onOpen: (actionId: string) => void) {
  const handler = useRef(onOpen);
  handler.current = onOpen;
  useEffect(() => {
    if (!corePush) return;
    const take = () => {
      const id = corePush.takeOpenedAction();
      if (id && actionId.test(id)) handler.current(id);
    };
    take();
    const tapped = corePush.addListener('onOpenAction', take);
    const active = AppState.addEventListener('change', (state) => { if (state === 'active') take(); });
    return () => { tapped.remove(); active.remove(); };
  }, []);
}

const key = 'empire-core-session-v1';
// The origin of a pairing whose Secure Enclave key Core enrolled, so the session can renew with Touch ID (P05-05).
const enrollmentKey = 'empire-core-enrollment-v1';
const keychainOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const credential = /^[A-Za-z0-9_-]{43}$/;
const privateHost = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2}ts\.net$/;

function coreOrigin(input: string) {
  const host = input.trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '');
  if (!privateHost.test(host)) throw new Error('Enter the private Tailscale HTTPS hostname.');
  return `https://${host}`;
}

class SessionRejected extends Error {}
/** Core refused a Touch ID renewal: the phone was revoked or paired elsewhere. */
class RenewalRejected extends Error {}
class CoreRefused extends Error {
  constructor(readonly code: string) { super(code); }
}

async function request(origin: string, route: string, method: 'POST' | 'GET' | 'PUT' | 'DELETE',
  lifetime: AbortSignal, options: { body?: object; token?: string } = {}) {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body) headers['Content-Type'] = 'application/json';
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (lifetime.aborted) abort();
  else lifetime.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(`${origin}/v1/mobile/${route}`, {
      method, headers, body: options.body ? JSON.stringify(options.body) : undefined,
      redirect: 'error', credentials: 'omit', signal: controller.signal,
    });
    if (response.status === 401) throw new SessionRejected();
    if (response.status >= 400 && response.status < 500) {
      const body = await response.json().catch(() => ({}));
      throw new CoreRefused(typeof body?.error === 'string' ? body.error : 'invalid_request');
    }
    if (!response.ok) throw new Error('Core is unavailable.');
    return response.status === 204 ? undefined : await response.json();
  } finally {
    clearTimeout(timeout);
    lifetime.removeEventListener('abort', abort);
  }
}

function sessionFrom(origin: string, value: unknown): Session {
  const data = value as (Partial<Session> & { approvals?: unknown }) | null;
  if (!data || typeof data.token !== 'string' || !credential.test(data.token) ||
      typeof data.expires_at !== 'string' || !(Date.parse(data.expires_at) > Date.now())) {
    throw new Error('Core returned an invalid session.');
  }
  return { origin, token: data.token, expires_at: data.expires_at, approvals: data.approvals === true };
}

export function useMobileCore() {
  const [lifetime] = useState(() => new AbortController());
  useEffect(() => () => lifetime.abort(), [lifetime]);
  const session = useRef<Session | undefined>(undefined);
  const savedOrigin = useRef<string | undefined>(undefined);
  // The last good Life, ledger and Treasury reads, each kept with its own Core timestamp if a later read fails.
  const latest = useRef<Pick<SavedSnapshot, 'life' | 'ledger' | 'treasury' | 'intelligence'>>({});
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
  const [actions, setActions] = useState<ActionList>();
  // Research items to review (IG08) are read live only and never saved in the offline snapshot.
  const [research, setResearch] = useState<LiveResearch>();
  const [reviewMessage, setReviewMessage] = useState('');
  // Invention proposals (P12-02) are also read live only and never saved.
  const [proposals, setProposals] = useState<LiveProposals>();
  const [proposalMessage, setProposalMessage] = useState('');
  // The managed project list (P05-06), also read live only.
  const [projects, setProjects] = useState<LiveProjects>();
  const [projectMessage, setProjectMessage] = useState('');
  // One change id per intended change, kept until Core answers, so a retry after a lost reply cannot act twice.
  const pendingChanges = useRef(new Map<string, string>());
  const [decisionMessage, setDecisionMessage] = useState('');
  const [push, setPush] = useState<PushStatus>();
  const pushRegistered = useRef<string | undefined>(undefined);
  const enrolled = useRef<string | undefined>(undefined);
  const [renewable, setRenewable] = useState(false);
  // A cancelled Touch ID prompt stops automatic renewal until the owner taps Unlock, so iOS's return to the
  // foreground after the prompt does not reopen it.
  const autoRenew = useRef(true);

  // Registers this phone for notifications once per session. Core keeps the registration until access is revoked.
  const registerPush = useCallback(async (current: Session) => {
    if (!corePush) {
      setPush('unavailable');
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The permission prompt waits for the owner; Apple's token answer normally takes seconds.
    const result = await Promise.race([
      corePush.register(),
      new Promise<PushRegistration>((resolve) => { timer = setTimeout(() => resolve({ status: 'failed' }), 60_000); }),
    ]).catch((): PushRegistration => ({ status: 'failed' })).finally(() => clearTimeout(timer));
    if (session.current !== current || lifetime.signal.aborted) return;
    if (result.status !== 'registered' || !result.token || !deviceToken.test(result.token)) {
      setPush(result.status === 'denied' ? 'denied' : 'failed');
      return;
    }
    const registration = `${current.token}:${result.token}`;
    if (pushRegistered.current === registration) return;
    try {
      await request(current.origin, 'push-registration', 'PUT', lifetime.signal,
        { token: current.token, body: { device_token: result.token } });
    } catch (error) {
      if (error instanceof SessionRejected) throw error;
      setPush('failed');
      return;
    }
    pushRegistered.current = registration;
    setPush('registered');
  }, [lifetime]);

  const forgetSession = useCallback(async () => {
    session.current = undefined;
    pushRegistered.current = undefined;
    setExpiresAt(undefined);
    setFresh(false);
    setActions(undefined);
    setResearch(undefined);
    setProposals(undefined);
    setProjects(undefined);
    setPush(undefined);
    await SecureStore.deleteItemAsync(key, keychainOptions);
  }, []);

  const clearSnapshot = useCallback(async () => {
    savedOrigin.current = undefined;
    latest.current = {};
    setSnapshot(undefined);
    setFresh(false);
    setStorageMessage('');
    await snapshotFile?.clear();
  }, []);

  const forgetEnrollment = useCallback(async () => {
    enrolled.current = undefined;
    setRenewable(false);
    await SecureStore.deleteItemAsync(enrollmentKey, keychainOptions);
  }, []);

  const revokeLocally = useCallback(async () => {
    const cleanup = await Promise.allSettled([clearSnapshot(), forgetSession(), forgetEnrollment(),
      approvalKey?.deleteKey()]);
    if (cleanup.some(({ status }) => status === 'rejected')) {
      setStorageMessage('Could not clear all local Core data. Try clearing the saved snapshot in Settings.');
    }
  }, [clearSnapshot, forgetEnrollment, forgetSession]);

  const run = useCallback(async (action: () => Promise<void>, fallback: string) => {
    if (lifetime.signal.aborted || inFlight.current) return;
    inFlight.current = true;
    setMessage('');
    setBusy(true);
    try {
      if (await snapshotFile?.isUnlocked() && !lifetime.signal.aborted) await action();
    } catch (error) {
      if (lifetime.signal.aborted) return;
      if (error instanceof RenewalRejected) {
        await revokeLocally();
        setMessage('Core no longer accepts this phone. Pair again on the Mac.');
      } else if (error instanceof SessionRejected && enrolled.current) {
        // Core restarted or the session ended; the enrolled key can renew it.
        await forgetSession();
        setMessage('The Core session ended. Unlock with Touch ID to continue.');
      } else if (error instanceof SessionRejected) {
        await revokeLocally();
        setMessage('Core rejected this session. Pair again on the Mac.');
      } else {
        setMessage(fallback);
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [forgetSession, lifetime, revokeLocally]);

  const read = useCallback(async (current: Session) => {
    if (Date.parse(current.expires_at) <= Date.now()) {
      await forgetSession();
      return;
    }
    let dashboard;
    let list: ActionList | undefined;
    let queue: LiveResearch | undefined;
    let offered: LiveProposals | undefined;
    let managed: LiveProjects | undefined;
    const parts: Pick<SavedSnapshot, 'life' | 'ledger' | 'treasury' | 'intelligence'> = {};
    try {
      dashboard = dashboardFrom(await request(current.origin, 'dashboard', 'GET', lifetime.signal, { token: current.token }));
      try {
        list = actionsFrom(await request(current.origin, 'actions', 'GET', lifetime.signal, { token: current.token }));
      } catch (error) {
        // The registry view stays usable when only the action list fails.
        if (error instanceof SessionRejected) throw error;
      }
      try {
        queue = liveResearchFrom(await request(current.origin, 'research', 'GET', lifetime.signal, { token: current.token }));
      } catch (error) {
        if (error instanceof SessionRejected) throw error;
      }
      try {
        offered = liveProposalsFrom(await request(current.origin, 'proposals', 'GET', lifetime.signal, { token: current.token }));
      } catch (error) {
        if (error instanceof SessionRejected) throw error;
      }
      try {
        managed = liveProjectsFrom(await request(current.origin, 'projects', 'GET', lifetime.signal, { token: current.token }));
      } catch (error) {
        if (error instanceof SessionRejected) throw error;
      }
      const optional = [['life', liveLifeFrom], ['ledger', liveLedgerFrom], ['treasury', liveTreasuryFrom],
        ['intelligence', liveIntelligenceFrom]] as const;
      for (const [route, parse] of optional) {
        try {
          (parts as Record<string, unknown>)[route] = parse(
            await request(current.origin, route, 'GET', lifetime.signal, { token: current.token }));
        } catch (error) {
          // Keep the last good view, which shows its own Core timestamp.
          if (error instanceof SessionRejected) throw error;
        }
      }
    } catch (error) {
      setFresh(false);
      setUnreachable(true);
      throw error;
    }
    if (session.current !== current || lifetime.signal.aborted) return;
    const next: SavedSnapshot = { origin: current.origin, dashboard };
    const previous = savedOrigin.current === current.origin ? latest.current : {};
    for (const field of ['life', 'ledger', 'treasury', 'intelligence'] as const) {
      const kept = parts[field] ?? previous[field];
      if (kept) (next as Record<string, unknown>)[field] = kept;
    }
    savedOrigin.current = next.origin;
    latest.current = { life: next.life, ledger: next.ledger, treasury: next.treasury, intelligence: next.intelligence };
    setSnapshot(next);
    setActions(list);
    setResearch(queue);
    setProposals(offered);
    setProjects(managed);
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

  // Renews the session by signing Core's challenge with the approval key, which asks for Touch ID (P05-05).
  const renew = useCallback(async (): Promise<Session | undefined> => {
    const origin = enrolled.current;
    if (!origin || !approvalKey) return;
    let challenge: string;
    try {
      ({ challenge } = await request(origin, 'session/challenge', 'POST', lifetime.signal, { body: {} }));
    } catch (error) {
      if (error instanceof SessionRejected) throw new RenewalRejected();
      throw error;
    }
    // Opening Empire already asked for Touch ID; reuse that fingerprint when it is fresh, otherwise ask.
    const message = renewalMessage(challenge);
    const reused = await snapshotFile?.signRenewal(message).catch(() => undefined);
    const signed = reused?.status === 'signed' ? reused : await approvalKey.sign(message, 'Unlock Empire Core');
    if (signed.status === 'key_invalid') throw new RenewalRejected();
    if (signed.status !== 'signed') {
      autoRenew.current = false;
      setMessage(signed.status === 'unavailable' ? 'Touch ID is unavailable, so Core stays locked.'
        : 'Core stays locked. Tap Unlock to try Touch ID again.');
      return;
    }
    let result: unknown;
    try {
      result = await request(origin, 'session/renew', 'POST', lifetime.signal,
        { body: { challenge, signature: signed.signature } });
    } catch (error) {
      if (error instanceof SessionRejected) throw new RenewalRejected();
      throw error;
    }
    if (lifetime.signal.aborted) return;
    const current = sessionFrom(origin, result);
    await SecureStore.setItemAsync(key, JSON.stringify(current), keychainOptions);
    session.current = current;
    setExpiresAt(current.expires_at);
    setMessage('');
    void registerPush(current).catch(() => setPush('failed'));
    return current;
  }, [lifetime, registerPush]);

  // Reads live data, renewing first when the session is missing, expired or no longer known to Core.
  const live = useCallback(async (manual: boolean) => {
    const current = session.current;
    if (current && Date.parse(current.expires_at) > Date.now()) {
      try {
        await read(current);
        return;
      } catch (error) {
        if (!(error instanceof SessionRejected) || !enrolled.current) throw error;
        await forgetSession();
      }
    } else if (current) {
      await forgetSession();
    }
    if (!enrolled.current || (!manual && !autoRenew.current)) return;
    autoRenew.current = true;
    const renewed = await renew();
    if (renewed) await read(renewed);
  }, [forgetSession, read, renew]);

  const restoreSnapshot = useCallback(async () => {
    try {
      const payload = await snapshotFile?.read();
      const restored = payload ? parseSnapshot(payload, coreOrigin) : undefined;
      if (payload && !restored) await clearSnapshot();
      if (restored) {
        savedOrigin.current = restored.origin;
        latest.current = { life: restored.life, ledger: restored.ledger, treasury: restored.treasury,
          intelligence: restored.intelligence };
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
      const enrollment = await SecureStore.getItemAsync(enrollmentKey, keychainOptions);
      if (enrollment) {
        try {
          enrolled.current = coreOrigin(JSON.parse(enrollment).origin);
          setRenewable(true);
        } catch {
          await forgetEnrollment();
        }
      }
      const saved = await SecureStore.getItemAsync(key, keychainOptions);
      if (lifetime.signal.aborted) return;
      let restored: Session | undefined;
      if (saved) {
        try {
          const data = JSON.parse(saved);
          restored = sessionFrom(coreOrigin(data.origin), data);
        } catch {
          await forgetSession();
        }
      }
      if (restored) {
        if (savedOrigin.current && savedOrigin.current !== restored.origin) await clearSnapshot();
        session.current = restored;
        setExpiresAt(restored.expires_at);
      }
      if (!networkRef.current && (restored || enrolled.current)) {
        await live(false);
        if (restored && session.current === restored) void registerPush(restored).catch(() => setPush('failed'));
      }
    }, 'Could not restore a live Core dashboard.');
  }, [clearSnapshot, forgetEnrollment, forgetSession, lifetime, live, registerPush, restoreSnapshot, run]);

  const refresh = useCallback((manual = false) => run(async () => {
    if (!networkRef.current) await live(manual);
  }, 'Core is unreachable. Check your private connection and refresh.'), [live, run]);
  const unlock = useCallback(() => refresh(true), [refresh]);

  const wasOffline = useRef(offline);
  useEffect(() => {
    if (wasOffline.current && !offline) void refresh();
    wasOffline.current = offline;
  }, [offline, refresh]);

  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(() => {
      void forgetSession().catch(() => undefined);
      setMessage(enrolled.current ? 'The Core session expired. Unlock with Touch ID to continue.'
        : 'The Core session expired. Pair again on the Mac.');
    }, Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt, forgetSession]);

  // Opening the app refreshes, renewing with Touch ID when the session has ended. Today the app lock remounts
  // this hook after the background, so the mount read covers it; this listener is the fallback. Only a return
  // from the background counts: a Touch ID sheet makes the app inactive, and refreshing when it closed cleared
  // the "Core stays locked" message and flickered the page after a cancel (P05-05, build 14).
  useEffect(() => {
    let wasBackground = false;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') wasBackground = true;
      else if (state === 'active' && wasBackground) {
        wasBackground = false;
        void refresh();
      }
    });
    return () => subscription.remove();
  }, [refresh]);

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
      // A fresh Secure Enclave key per pairing; without one the session stays read-only.
      const device_key = await approvalKey?.createKey().catch(() => null) ?? null;
      try {
        result = await request(origin, 'session', 'POST', lifetime.signal,
          { body: device_key ? { code: trimmed, device_key } : { code: trimmed } });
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
      if (current.approvals) {
        await SecureStore.setItemAsync(enrollmentKey, JSON.stringify({ origin }), keychainOptions);
        enrolled.current = origin;
        autoRenew.current = true;
        setRenewable(true);
      } else {
        await forgetEnrollment();
      }
      session.current = current;
      setExpiresAt(current.expires_at);
      await read(current);
      void registerPush(current).catch(() => setPush('failed'));
    }, 'Could not connect to Core. Check the private connection and issue a new code if needed.');
  }

  function disconnect() {
    return run(async () => {
      const current = session.current;
      if (current) await request(current.origin, 'session', 'DELETE', lifetime.signal, { token: current.token });
      await revokeLocally();
      setMessage(current ? 'The Core session was revoked.'
        : 'This phone forgot its Core pairing. To remove it from Core too, run npm run core:mobile -- revoke on the Mac.');
    }, 'Could not revoke the session. Retry here or revoke it on the Mac.');
  }

  function decide(action: MobileAction, decision: Decision, completion?: Completion) {
    setDecisionMessage('');
    return run(async () => {
      const current = session.current;
      if (!current || networkRef.current || !fresh) {
        setDecisionMessage('Decisions need a live Core connection.');
        return;
      }
      if (!approvalKey) throw new Error('Decision support unavailable');
      const decision_id = await approvalKey.randomUUID();
      const route = `actions/${action.action_id}`;
      const body: Record<string, string | number> = { decision_id, decision };
      if (decision === 'complete_manually') {
        if (!completion) {
          setDecisionMessage('Add evidence before marking the action done.');
          return;
        }
        Object.assign(body, completion);
      }
      if (decision === 'defer') {
        const until = deferUntil(action, Date.now());
        if (!until) {
          setDecisionMessage(decisionErrors.action_invalid_deferral);
          return;
        }
        body.defer_until = until;
      }
      try {
        if (decision === 'approve') {
          if (!current.approvals) {
            setDecisionMessage(decisionErrors.approval_key_missing);
            return;
          }
          const { challenge } = await request(current.origin, `${route}/approval-challenge`, 'POST', lifetime.signal,
            { token: current.token, body: { decision_id } });
          const signed = await approvalKey.sign(approvalMessage(challenge, action.action_id, decision_id),
            approvalReason(action));
          if (signed.status !== 'signed') {
            setDecisionMessage({
              cancelled: 'Approval cancelled. Nothing was sent to Core.',
              busy: 'Touch ID is already open.',
              failed: 'Touch ID did not verify your fingerprint. Nothing was approved.',
              unavailable: 'Touch ID is unavailable, so this action cannot be approved here.',
              key_invalid: 'The approval key changed or was removed, for example after a fingerprint change. Pair again.',
            }[signed.status]);
            return;
          }
          body.signature = signed.signature;
        }
        await request(current.origin, `${route}/decisions`, 'POST', lifetime.signal, { token: current.token, body });
      } catch (error) {
        if (error instanceof CoreRefused) {
          setDecisionMessage(decisionErrors[error.code] ?? 'Core did not accept this decision.');
          if (session.current === current) await read(current).catch(() => undefined);
          return;
        }
        throw error;
      }
      setDecisionMessage({
        approve: 'Approved with Touch ID and recorded by Core.', reject: 'Rejected and recorded by Core.',
        defer: 'Deferred for one day and recorded by Core.', request_research: 'Research requested and recorded by Core.',
        complete_manually: 'Marked done and recorded by Core.',
      }[decision]);
      if (session.current === current) await read(current).catch(() => undefined);
    }, 'Could not send the decision. Check the private connection; nothing is recorded unless Core confirms it.');
  }

  function reviewResearch(item: ResearchItem, relevant: boolean) {
    setReviewMessage('');
    return run(async () => {
      const current = session.current;
      if (!current || networkRef.current || !fresh) {
        setReviewMessage('Reviews need a live Core connection.');
        return;
      }
      try {
        await request(current.origin, 'research/reviews', 'POST', lifetime.signal, { token: current.token,
          body: { run_id: item.run_id, item_id: item.item_id, relevant } });
      } catch (error) {
        if (!(error instanceof CoreRefused)) throw error;
        setReviewMessage(reviewErrors[error.code] ?? 'Core did not accept this review.');
        if (session.current === current) await read(current).catch(() => undefined);
        return;
      }
      setReviewMessage(relevant ? 'Recorded as relevant.' : 'Recorded as not relevant.');
      if (session.current === current) await read(current).catch(() => undefined);
    }, 'Could not send the review. Check the private connection; nothing is recorded unless Core confirms it.');
  }

  function decideProposal(proposal: Proposal, decision: 'pursue' | 'decline') {
    setProposalMessage('');
    return run(async () => {
      const current = session.current;
      if (!current || networkRef.current || !fresh) {
        setProposalMessage('Decisions need a live Core connection.');
        return;
      }
      try {
        await request(current.origin, 'proposals/decisions', 'POST', lifetime.signal, { token: current.token,
          body: { concept_id: proposal.concept_id, decision } });
      } catch (error) {
        if (!(error instanceof CoreRefused)) throw error;
        setProposalMessage(proposalErrors[error.code] ?? 'Core did not accept this decision.');
        if (session.current === current) await read(current).catch(() => undefined);
        return;
      }
      setProposalMessage(decision === 'pursue'
        ? `Recorded: pursue ${proposal.title}. It enters the plan when promoted.` : `Recorded: decline ${proposal.title}.`);
      if (session.current === current) await read(current).catch(() => undefined);
    }, 'Could not send the decision. Check the private connection; nothing is recorded unless Core confirms it.');
  }

  // Asks Core what removing a project would do right now. The confirmation shows this before Touch ID.
  function previewRemoval(project: Project) {
    setProjectMessage('');
    let preview: RemovalPreview | undefined;
    return run(async () => {
      const current = session.current;
      if (!current || networkRef.current || !fresh) {
        setProjectMessage('Project changes need a live Core connection.');
        return;
      }
      try {
        preview = removalPreviewFrom(await request(current.origin, `projects/${project.id}/removal`, 'GET',
          lifetime.signal, { token: current.token }));
      } catch (error) {
        if (!(error instanceof CoreRefused)) throw error;
        setProjectMessage(projectErrors[error.code] ?? 'Core did not describe this removal.');
      }
    }, 'Could not reach Core. Check the private connection and try again.').then(() => preview);
  }

  // Signs one project change with Touch ID and sends it. Resolves true when Core recorded it.
  function changeProject(change: { register: Registration } | { remove: RemovalPreview }) {
    setProjectMessage('');
    let recorded = false;
    return run(async () => {
      const current = session.current;
      if (!current || networkRef.current || !fresh) {
        setProjectMessage('Project changes need a live Core connection.');
        return;
      }
      if (!approvalKey) throw new Error('Approval support unavailable');
      if (!current.approvals) {
        setProjectMessage(projectErrors.approval_key_missing);
        return;
      }
      const operation = 'register' in change ? registrationOperation(change.register)
        : removalOperation(change.remove.project_id, change.remove.outcome);
      const intent = JSON.stringify(operation);
      const change_id = pendingChanges.current.get(intent) ?? await approvalKey.randomUUID();
      pendingChanges.current.set(intent, change_id);
      const route = 'register' in change ? 'projects/registrations' : `projects/${change.remove.project_id}/removals`;
      const body: Record<string, unknown> = 'register' in change ? { change_id, ...change.register }
        : { change_id, expected_outcome: change.remove.outcome };
      try {
        const { challenge } = await request(current.origin, 'projects/change-challenge', 'POST', lifetime.signal,
          { token: current.token, body: { change_id } });
        const signed = await approvalKey.sign(projectChangeMessage(challenge, change_id, operation), changeReason(change));
        if (signed.status !== 'signed') {
          setProjectMessage({
            cancelled: 'Cancelled. Nothing was sent to Core.',
            busy: 'Touch ID is already open.',
            failed: 'Touch ID did not verify your fingerprint. Nothing changed.',
            unavailable: 'Touch ID is unavailable, so projects cannot change here.',
            key_invalid: 'The approval key changed or was removed, for example after a fingerprint change. Pair again.',
          }[signed.status]);
          return;
        }
        await request(current.origin, route, 'POST', lifetime.signal,
          { token: current.token, body: { ...body, signature: signed.signature } });
      } catch (error) {
        if (error instanceof CoreRefused) {
          if (error.code !== 'approval_signature_invalid') pendingChanges.current.delete(intent);
          setProjectMessage(projectErrors[error.code] ?? 'Core did not accept this change.');
          if (session.current === current) await read(current).catch(() => undefined);
          return;
        }
        throw error;
      }
      pendingChanges.current.delete(intent);
      recorded = true;
      setProjectMessage('register' in change ? `Registered ${change.register.name}. Core recorded it.`
        : change.remove.outcome === 'delete' ? `Deleted ${change.remove.name}. Core kept a record of the removal.`
        : `Stopped and archived ${change.remove.name}. Its history is kept.`);
      if (session.current === current) await read(current).catch(() => undefined);
    }, 'Could not send the change. Check the private connection; nothing changes unless Core confirms it. ' +
      'Trying again is safe.').then(() => recorded);
  }

  const status: 'offline' | 'live' | 'saved' = offline || unreachable ? 'offline' : fresh ? 'live' : 'saved';
  return {
    dashboard: snapshot?.dashboard, life: snapshot?.life, ledger: snapshot?.ledger, treasury: snapshot?.treasury,
    intelligence: snapshot?.intelligence, push, status, expiresAt, busy, message, storageMessage,
    connect, disconnect, refresh: unlock, offline, renewable, actions, decide, decisionMessage, research, reviewResearch, reviewMessage,
    proposals, decideProposal, proposalMessage, projects, projectMessage, previewRemoval, changeProject,
    approvals: session.current?.approvals ?? false,
    removeSnapshot: () => run(clearSnapshot, 'Could not clear the saved Core snapshot.'),
  };
}

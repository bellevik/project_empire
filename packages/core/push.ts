import { createPrivateKey, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { connect, constants } from 'node:http2';
import type { ClientHttp2Session } from 'node:http2';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { findAction, statusOf } from './actions.ts';

export const defaultApnsDirectory = join(homedir(), 'Library/Application Support/Empire/apns');
export const deviceTokenFormat = /^(?:[0-9a-f]{2}){32,100}$/;
const appleId = /^[A-Z0-9]{10}$/;
const bundleId = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
// Apple rejects provider tokens older than an hour and throttles refreshes more often than every 20 minutes.
const tokenLifetime = 40 * 60_000;
const openStatuses = new Set(['pending', 'deferred', 'research_requested', 'approved', 'approval_expired']);
// These answers mean the stored device token will never work again.
const goneReasons = new Set(['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic']);

export type ApnsKey = { keyId: string; teamId: string; topic: string; key: KeyObject };
export type ApnsResponse = { status: number; reason?: string; apnsId?: string };
export type ApnsTransport = {
  post(path: string, headers: Record<string, string>, body: string): Promise<ApnsResponse>;
  close(): void;
};
/** One notification. Text stays generic: Apple and the lock screen see it. */
export type PushMessage = {
  body: string;
  collapseId: string;
  expiresAt: Date;
  /** Opens this action when tapped. Without it, a tap opens the app. */
  actionId?: string;
  /** 10 delivers now; 5 lets the phone deliver when convenient. */
  priority?: 10 | 5;
};
export type PushSender = {
  send(deviceToken: string, actionId: string, expiresAt: Date): Promise<ApnsResponse>;
  sendMessage(deviceToken: string, message: PushMessage): Promise<ApnsResponse>;
  close(): void;
};
export const actionWaitingText = 'An action is waiting for your decision.';
const collapseFormat = /^[A-Za-z0-9:-]{1,64}$/;

function ownerOnly(path: string, mode: number, directory: boolean) {
  const info = lstatSync(path);
  const kind = directory ? info.isDirectory() : info.isFile();
  if (!kind || info.uid !== process.getuid?.() || (info.mode & 0o777) !== mode) {
    throw new Error(`${path} must be owned by this user with mode ${mode.toString(8).padStart(4, '0')}`);
  }
}

/** Reads the key installed by scripts/apns-key.py, with the same ownership and mode checks. */
export function loadApnsKey(directory = defaultApnsDirectory): ApnsKey {
  ownerOnly(directory, 0o700, true);
  const keyPath = join(directory, 'AuthKey.p8');
  const settingsPath = join(directory, 'apns.json');
  ownerOnly(keyPath, 0o600, false);
  ownerOnly(settingsPath, 0o600, false);
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
  if (!appleId.test(settings.key_id) || !appleId.test(settings.team_id) || !bundleId.test(settings.topic) ||
      settings.environment !== 'production') {
    throw new Error('The APNs settings are incomplete');
  }
  const key = createPrivateKey(readFileSync(keyPath));
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('The APNs key must be a P-256 key');
  }
  return { keyId: settings.key_id, teamId: settings.team_id, topic: settings.topic, key };
}

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** An ES256 provider authentication token, as APNs specifies. */
export function providerToken({ keyId, teamId, key }: ApnsKey, issuedAt: number) {
  const unsigned = `${encode({ alg: 'ES256', kid: keyId })}.${encode({ iss: teamId, iat: Math.floor(issuedAt / 1000) })}`;
  const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `${unsigned}.${signature.toString('base64url')}`;
}

/** One reused HTTP/2 connection to APNs, reopened after errors. */
export function http2Transport(origin = 'https://api.push.apple.com'): ApnsTransport {
  let session: ClientHttp2Session | undefined;
  const open = () => {
    if (session && !session.closed && !session.destroyed) return session;
    const opened = connect(origin);
    const forget = () => { if (session === opened) session = undefined; };
    opened.on('error', forget).on('goaway', forget).on('close', forget);
    opened.setTimeout(5 * 60_000, () => opened.close());
    session = opened;
    return opened;
  };
  return {
    post(path, headers, body) {
      return new Promise((resolve, reject) => {
        const request = open().request({ ...headers, ':method': 'POST', ':path': path });
        request.setTimeout(10_000, () => request.close(constants.NGHTTP2_CANCEL));
        let status = 0;
        let apnsId: string | undefined;
        const chunks: Buffer[] = [];
        request.on('response', (response) => {
          status = Number(response[':status']);
          apnsId = typeof response['apns-id'] === 'string' ? response['apns-id'] : undefined;
        });
        request.on('data', (chunk: Buffer) => { if (chunks.length < 16) chunks.push(chunk); });
        request.on('error', reject);
        request.on('close', () => {
          if (!status) return reject(new Error('APNs closed the request without a response'));
          let reason: string | undefined;
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}').reason;
            if (typeof parsed === 'string' && /^[A-Za-z]{1,64}$/.test(parsed)) reason = parsed;
          } catch { /* APNs answers 200 with an empty body. */ }
          resolve({ status, reason, apnsId });
        });
        request.end(body);
      });
    },
    close() { session?.close(); },
  };
}

/** Sends generic alert text. A notification names at most an action; the app reads details over the private connection. */
export function apnsSender(credentials: ApnsKey, transport: ApnsTransport = http2Transport(), now = Date.now): PushSender {
  let cached: { token: string; issuedAt: number } | undefined;
  const bearer = () => {
    const time = now();
    if (!cached || time - cached.issuedAt >= tokenLifetime || time < cached.issuedAt) {
      cached = { token: providerToken(credentials, time), issuedAt: time };
    }
    return cached.token;
  };
  const sendMessage = async (deviceToken: string, message: PushMessage) => {
    if (!deviceTokenFormat.test(deviceToken)) throw new Error('Invalid device token');
    if (!collapseFormat.test(message.collapseId)) throw new Error('Invalid collapse ID');
    const body = JSON.stringify({
      aps: { alert: { title: 'Empire', body: message.body }, sound: 'default' },
      ...(message.actionId ? { action_id: message.actionId } : {}),
    });
    const response = await transport.post(`/3/device/${deviceToken}`, {
      authorization: `bearer ${bearer()}`, 'apns-topic': credentials.topic, 'apns-push-type': 'alert',
      'apns-priority': String(message.priority ?? 10),
      'apns-expiration': String(Math.floor(message.expiresAt.valueOf() / 1000)),
      'apns-collapse-id': message.collapseId, 'content-type': 'application/json',
    }, body);
    if (response.reason === 'ExpiredProviderToken' || response.reason === 'InvalidProviderToken') cached = undefined;
    return response;
  };
  return {
    send: (deviceToken, actionId, expiresAt) =>
      sendMessage(deviceToken, { body: actionWaitingText, collapseId: actionId, expiresAt, actionId }),
    sendMessage,
    close: () => transport.close(),
  };
}

export async function registerDevice(pool: Pool, deviceToken: string) {
  await pool.query(`
    INSERT INTO empire_core.push_registration (singleton, device_token) VALUES (true, $1)
    ON CONFLICT (singleton) DO UPDATE SET device_token = EXCLUDED.device_token, registered_at = clock_timestamp()
  `, [deviceToken]);
}

export async function forgetDevice(pool: Pool) {
  await pool.query('DELETE FROM empire_core.push_registration');
}

export type PushOutcome = { delivery_id: string; outcome: 'accepted' | 'rejected' | 'failed'; apns_status: number | null;
  apns_reason: string | null };

/**
 * Sends one notification for an open action and records the outcome. Returns a reason string when nothing
 * was sent. A rejected device token is removed so later sends do not retry it.
 */
export async function pushAction(pool: Pool, sender: PushSender, actionId: string):
  Promise<PushOutcome | 'action_not_found' | 'action_closed' | 'no_device'> {
  const action = await findAction(pool, actionId);
  if (!action) return 'action_not_found';
  if (!openStatuses.has(statusOf(action))) return 'action_closed';
  const { rows: [device] } = await pool.query<{ device_token: string }>(
    'SELECT device_token FROM empire_core.push_registration');
  if (!device) return 'no_device';
  let response: ApnsResponse | undefined;
  try {
    response = await sender.send(device.device_token, actionId, action.deadline_at);
  } catch {
    response = undefined;
  }
  const outcome = !response ? 'failed' : response.status === 200 ? 'accepted' : 'rejected';
  if (response?.reason && goneReasons.has(response.reason)) {
    await pool.query('DELETE FROM empire_core.push_registration WHERE device_token = $1', [device.device_token]);
  }
  const apnsId = response?.apnsId && /^[0-9a-fA-F-]{36}$/.test(response.apnsId) ? response.apnsId : null;
  const { rows: [row] } = await pool.query<PushOutcome>(`
    INSERT INTO empire_core.push_deliveries (action_id, reason, outcome, apns_status, apns_reason, apns_id)
    VALUES ($1, 'operator_test', $2, $3, $4, $5) RETURNING delivery_id, outcome, apns_status, apns_reason
  `, [actionId, outcome, response?.status ?? null, response?.reason ?? null, apnsId]);
  return row;
}

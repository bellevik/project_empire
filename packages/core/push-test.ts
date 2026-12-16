import { readCoreToken } from './config.ts';

const [command, actionId] = process.argv.slice(2);
if (command !== 'test' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(actionId ?? '') ||
    process.argv.length !== 4) {
  throw new Error('Usage: npm run core:push -- test ACTION_ID');
}
const response = await fetch('http://127.0.0.1:4310/v1/push/test', {
  method: 'POST',
  headers: { authorization: `Bearer ${readCoreToken()}`, 'content-type': 'application/json' },
  body: JSON.stringify({ action_id: actionId }),
  redirect: 'error',
  signal: AbortSignal.timeout(15_000),
});
const body = await response.json().catch(() => ({})) as Record<string, unknown>;
const explanations: Record<string, string> = {
  push_unavailable: 'Core was started without EMPIRE_MOBILE_ENABLED=1 and EMPIRE_PUSH_ENABLED=1.',
  no_device: 'No phone is registered. Pair the app, allow notifications, and try again.',
  action_closed: 'That action is closed, so a notification would open nothing.',
  action_not_found: 'Core has no action with that ID.',
};
if (!response.ok) {
  throw new Error(explanations[String(body.error)] ?? `The local Core rejected the request (HTTP ${response.status})`);
}
console.log(body.outcome === 'accepted' ? 'Apple accepted the notification.'
  : `Apple did not accept the notification: HTTP ${body.apns_status ?? 'none'} ${body.apns_reason ?? ''}`.trim());

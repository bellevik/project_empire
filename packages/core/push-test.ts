import { readCoreToken } from './config.ts';

const usage = `Usage:
  npm run core:push -- test ACTION_ID
  npm run core:push -- policy
  npm run core:push -- policy [--on | --off] [--quiet HH:MM-HH:MM] [--time-zone ZONE]
                              [--digest DAY HH:MM] [--critical-bypass on|off]`;
const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const time = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

function fail(): never {
  throw new Error(usage);
}

async function call(method: string, path: string, body?: object) {
  const response = await fetch(`http://127.0.0.1:4310${path}`, {
    method,
    headers: { authorization: `Bearer ${readCoreToken()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  return { response, body: await response.json().catch(() => ({})) as Record<string, unknown> };
}

function parsePolicy(args: string[]) {
  const changes: Record<string, unknown> = {};
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    const next = () => args[++index] ?? fail();
    if (flag === '--on' || flag === '--off') changes.enabled = flag === '--on';
    else if (flag === '--quiet') {
      const [start, end] = next().split('-');
      if (!time.test(start ?? '') || !time.test(end ?? '')) fail();
      Object.assign(changes, { quiet_start: start, quiet_end: end });
    } else if (flag === '--time-zone') changes.time_zone = next();
    else if (flag === '--digest') {
      const day = days.indexOf(next().toLowerCase().slice(0, 3)) + 1;
      const at = next();
      if (!day || !time.test(at)) fail();
      Object.assign(changes, { digest_weekday: day, digest_time: at });
    } else if (flag === '--critical-bypass') {
      const value = next();
      if (value !== 'on' && value !== 'off') fail();
      changes.critical_bypass = value === 'on';
    } else fail();
  }
  return changes;
}

function describe(policy: Record<string, unknown>) {
  const quiet = policy.quiet_start === policy.quiet_end ? 'none' : `${policy.quiet_start}–${policy.quiet_end}`;
  return [
    `Automatic notifications: ${policy.enabled ? 'on' : 'off'}`,
    `Quiet hours: ${quiet} (${policy.time_zone})`,
    `Critical alerts during quiet hours: ${policy.critical_bypass
      ? `allowed (consent recorded ${policy.critical_bypass_consented_at})` : 'held until quiet hours end'}`,
    `Weekly digest: ${days[Number(policy.digest_weekday) - 1]} ${policy.digest_time}`,
  ].join('\n');
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'test') {
  const [actionId] = rest;
  if (rest.length !== 1 || !uuid.test(actionId)) fail();
  const { response, body } = await call('POST', '/v1/push/test', { action_id: actionId });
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
} else if (command === 'policy') {
  const changes = parsePolicy(rest);
  const { response, body } = Object.keys(changes).length
    ? await call('PATCH', '/v1/push/policy', changes) : await call('GET', '/v1/push/policy');
  if (!response.ok) {
    throw new Error(body.error === 'invalid_time_zone' ? 'Unknown time zone. Use a name such as Europe/Stockholm.'
      : `The local Core rejected the request (HTTP ${response.status})`);
  }
  console.log(describe(body));
} else {
  fail();
}

import { readCoreToken } from './config.ts';

const command = process.argv[2];
if ((command !== 'issue' && command !== 'revoke') || process.argv.length !== 3) {
  throw new Error('Usage: npm run core:mobile -- issue|revoke');
}
const response = await fetch('http://127.0.0.1:4310/v1/mobile/pairing', {
  method: command === 'issue' ? 'POST' : 'DELETE',
  headers: { authorization: `Bearer ${readCoreToken()}` },
  redirect: 'error',
  signal: AbortSignal.timeout(5_000),
});
if (!response.ok) throw new Error(`The local Core rejected the operation (HTTP ${response.status})`);
if (command === 'issue') {
  const { token, expires_at } = await response.json() as { token: string; expires_at: string };
  console.log(`Pairing code (copy directly into Empire, expires ${expires_at}):\n${token}`);
} else {
  console.log('The mobile pairing code and session were revoked.');
}

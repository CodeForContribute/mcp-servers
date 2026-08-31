/**
 * One-time (or re-auth) login. Run this in a terminal you can see:
 *
 *   node login.js
 *
 * Scan the QR with WhatsApp on your phone:
 *   Settings -> Linked devices -> Link a device
 *
 * The session is saved to .wwebjs_auth/ and reused by server.js.
 * Only one process may use that session dir at a time; this refuses to start
 * if Claude Code's MCP server already holds it, rather than corrupting it.
 */
import qrcode from 'qrcode-terminal';
import { createClient, AUTH_DIR } from './client.js';
import { acquireLock } from './lock.js';

try {
  acquireLock('login.js');
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

const client = createClient();
let sawQr = false;

client.on('qr', (qr) => {
  sawQr = true;
  console.log('\nScan this QR in WhatsApp -> Settings -> Linked devices:\n');
  qrcode.generate(qr, { small: true });
  console.log('\nWaiting for scan... (QR refreshes every ~20s)\n');
});

client.on('authenticated', () => {
  console.log('Authenticated. Saving session...');
});

client.on('auth_failure', (msg) => {
  console.error('Authentication failed:', msg);
  process.exit(1);
});

client.on('ready', async () => {
  const me = client.info?.pushname || client.info?.wid?.user || 'unknown';
  console.log(
    sawQr
      ? `\nLinked successfully as "${me}".`
      : `\nAlready linked as "${me}" — existing session is valid.`
  );
  console.log(`Session stored in: ${AUTH_DIR}`);
  await client.destroy();
  process.exit(0);
});

console.log('Starting WhatsApp Web (this takes ~10-30s)...');
client.initialize().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});

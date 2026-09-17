/**
 * One-time (or re-auth) login. Run this in a terminal you can see:
 *
 *   node login.js
 *
 * A real Chrome window opens on the LinkedIn sign-in page. Sign in yourself —
 * including any 2FA or security checkpoint. Nothing types your credentials for
 * you and nothing reads them; this script only waits until LinkedIn considers
 * you signed in, then saves the profile.
 *
 * The session is stored in .chrome-profile/ and reused by server.js.
 * Only one process may use that profile at a time, so this refuses to start
 * while the MCP server holds it.
 */
import { launch, newPage, PROFILE_DIR, BASE } from './browser.js';
import { acquireLock } from './lock.js';

const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;

try {
  acquireLock('login.js');
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

console.log('Opening Chrome… sign in to LinkedIn in the window that appears.');

const browser = await launch({ headful: true });
const page = await newPage(browser);
await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });

const deadline = Date.now() + LOGIN_TIMEOUT_MS;
let signedIn = false;

while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 2000));

  let url;
  try {
    url = page.url();
  } catch {
    break; // window closed
  }

  // LinkedIn drops you on /feed once the session is real.
  if (/linkedin\.com\/(feed|in\/|mynetwork|jobs)/.test(url)) {
    signedIn = true;
    break;
  }
}

if (signedIn) {
  console.log('\nSigned in. Session saved to:', PROFILE_DIR);
  console.log('You can close this window; start the MCP server with `node server.js`.');
} else {
  console.error('\nTimed out waiting for sign-in. Nothing was saved beyond the browser profile.');
}

await browser.close();
process.exit(signedIn ? 0 : 1);

/**
 * One-time setup helper.
 *
 *   node setup.js
 *
 * Validates the access token, finds the Facebook Pages it can see, and prints
 * the Instagram Business/Creator account id behind each — plus the exact
 * command to store that id.
 *
 * How to get a token (Meta does not let a script do this for you):
 *   1. developers.facebook.com → create an app (type: Business).
 *   2. Add the "Instagram Graph API" and "Facebook Login" products.
 *   3. Your Instagram account must be Business or Creator and linked to a
 *      Facebook Page you administer. A personal IG account cannot use this API.
 *   4. Graph API Explorer → select your app → get a User token with:
 *        instagram_basic, instagram_content_publish, instagram_manage_insights,
 *        instagram_manage_messages, pages_show_list, pages_read_engagement,
 *        pages_manage_metadata, business_management
 *   5. Exchange it for a long-lived token (60 days), then store it:
 *        security add-generic-password -s instagram-graph-token -a "$USER" -w '<TOKEN>'
 */
import { get } from './api.js';
import { KEYCHAIN, GRAPH_VERSION } from './config.js';

console.log(`Graph API ${GRAPH_VERSION}\n`);

try {
  const me = await get('me', { fields: 'id,name' });
  console.log(`Token belongs to: ${me.name || '(no name)'} (${me.id})\n`);
} catch (err) {
  console.error('Token check failed:', err.message);
  console.error('\nSee the header of this file for how to obtain a token.');
  process.exit(1);
}

let pages;
try {
  pages = await get('me/accounts', {
    fields: 'id,name,instagram_business_account{id,username,followers_count}',
  });
} catch (err) {
  console.error('Could not list Pages:', err.message);
  console.error('The token probably lacks pages_show_list.');
  process.exit(1);
}

const rows = pages.data || [];
if (!rows.length) {
  console.error('No Facebook Pages visible to this token.');
  console.error('An Instagram Business/Creator account linked to a Page is required.');
  process.exit(1);
}

console.log('Pages this token can see:\n');
let found = null;
for (const p of rows) {
  const ig = p.instagram_business_account;
  console.log(`  ${p.name} (page ${p.id})`);
  if (ig) {
    console.log(`    └─ Instagram: @${ig.username} — id ${ig.id}` +
      (ig.followers_count != null ? ` — ${ig.followers_count} followers` : ''));
    found = found || ig;
  } else {
    console.log('    └─ no linked Instagram Business/Creator account');
  }
}

if (!found) {
  console.error('\nNone of these Pages has a linked Instagram Business/Creator account.');
  console.error('Link one in the Instagram app: Settings → Account type and tools.');
  process.exit(1);
}

console.log(`\nStore the account id so the server can use it:\n`);
console.log(`  security add-generic-password -s ${KEYCHAIN.igUser} -a "$USER" -w '${found.id}'\n`);
console.log('Then start the server with `node server.js`.');

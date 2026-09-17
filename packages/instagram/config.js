/**
 * Credential resolution for the Instagram Graph API.
 *
 * Looks for a token in this order:
 *   1. $INSTAGRAM_MCP_TOKEN
 *   2. macOS Keychain, service `instagram-graph-token`
 *
 * Keychain is the default because that is where this machine already keeps
 * API tokens, and it keeps the value out of dotfiles and shell history.
 */
import { execFileSync } from 'node:child_process';

const KEYCHAIN_SERVICE = 'instagram-graph-token';
const KEYCHAIN_IG_USER = 'instagram-ig-user-id';

export const GRAPH_VERSION = process.env.INSTAGRAM_MCP_GRAPH_VERSION || 'v21.0';
export const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;

function fromKeychain(service) {
  try {
    return execFileSync('security', ['find-generic-password', '-s', service, '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

/** The access token, or a thrown error explaining exactly how to supply one. */
export function getToken() {
  const token = (process.env.INSTAGRAM_MCP_TOKEN || '').trim() || fromKeychain(KEYCHAIN_SERVICE);
  if (!token) {
    throw new Error(
      'No Instagram access token. Store one in the Keychain:\n' +
        `  security add-generic-password -s ${KEYCHAIN_SERVICE} -a "$USER" -w '<TOKEN>'\n` +
        'or set INSTAGRAM_MCP_TOKEN. Run `node setup.js` for how to obtain the token.'
    );
  }
  return token;
}

/**
 * The Instagram Business/Creator account id these tools act as.
 * `setup.js` discovers it and prints the command to store it.
 */
export function getIgUserId() {
  const id =
    (process.env.INSTAGRAM_MCP_IG_USER_ID || '').trim() || fromKeychain(KEYCHAIN_IG_USER);
  if (!id) {
    throw new Error(
      'No Instagram business account id. Run `node setup.js` — it finds the id and prints ' +
        'the command to store it in the Keychain.'
    );
  }
  return id;
}

export const KEYCHAIN = { token: KEYCHAIN_SERVICE, igUser: KEYCHAIN_IG_USER };

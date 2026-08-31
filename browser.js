/**
 * Chrome launcher for the LinkedIn MCP server.
 *
 * Uses puppeteer-core against system Chrome rather than bundling Chromium:
 * the download is ~150MB and a real Chrome build is markedly less likely to be
 * flagged as automation.
 *
 * The session lives in a persisted profile directory, so you log in once by
 * hand and every later run reuses those cookies.
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import puppeteer from 'puppeteer-core';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Where the logged-in session is persisted. Delete this dir to force a re-login. */
export const PROFILE_DIR = join(HERE, '.chrome-profile');

const CHROME =
  process.env.LINKEDIN_MCP_CHROME ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export const BASE = 'https://www.linkedin.com';

/**
 * Only LinkedIn. `get_job` and `get_profile` take caller-supplied strings, and
 * this browser carries a logged-in session and sits on the user's network, so
 * an unchecked URL is both an SSRF primitive and a way to hand a hostile page
 * a sandbox-free renderer. Parse, then allow-list the host.
 */
const ALLOWED_HOST = /(^|\.)linkedin\.com$/i;

export function isLinkedInUrl(candidate) {
  let u;
  try {
    u = new URL(candidate);
  } catch {
    return false;
  }
  return (u.protocol === 'https:' || u.protocol === 'http:') && ALLOWED_HOST.test(u.hostname);
}

/**
 * Turn caller input into a LinkedIn URL under `expectedPath`, or throw.
 * Accepts a full URL or a bare slug/id.
 */
export function linkedInUrl(input, expectedPath, { slug = /^[A-Za-z0-9._-]{1,120}$/ } = {}) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('Empty input.');

  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) {
    const candidate = raw.startsWith('//') ? `https:${raw}` : raw;
    if (!isLinkedInUrl(candidate)) {
      throw new Error(
        `Refusing to open "${raw}" — this tool only opens linkedin.com URLs.`
      );
    }
    const u = new URL(candidate);
    if (expectedPath && !u.pathname.startsWith(expectedPath)) {
      throw new Error(
        `That LinkedIn URL is not a ${expectedPath} page (got "${u.pathname}").`
      );
    }
    u.protocol = 'https:';
    return u.toString();
  }

  const bare = raw.replace(/^\/+|\/+$/g, '');
  if (!slug.test(bare)) {
    throw new Error(`"${raw}" is not a valid ${expectedPath} identifier.`);
  }
  return `${BASE}${expectedPath}${bare}/`;
}

/**
 * Launch Chrome against the persisted profile.
 * `headful` forces a visible window — required for login, and useful when
 * LinkedIn throws a checkpoint the user has to clear themselves.
 */
export async function launch({ headful = false } = {}) {
  return puppeteer.launch({
    executablePath: CHROME,
    headless: headful ? false : 'new',
    userDataDir: PROFILE_DIR,
    defaultViewport: { width: 1440, height: 900 },
    // No --no-sandbox here: this browser renders pages we do not control, and
    // the renderer sandbox is what keeps a page exploit off the rest of the
    // machine. It is not needed to run Chrome as a normal user on macOS.
    args: [
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1440,900',
    ],
  });
}

/** A page with a plausible desktop fingerprint. */
export async function newPage(browser) {
  const page = await browser.newPage();
  await page.setUserAgent(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
      '(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
  );
  page.setDefaultNavigationTimeout(60_000);
  page.setDefaultTimeout(30_000);
  return page;
}

/** Give the SPA a moment to settle after a route change. */
export const settle = (ms = 1500) => new Promise((r) => setTimeout(r, ms));

/**
 * Navigate and confirm we are still authenticated.
 * LinkedIn bounces logged-out sessions to /login or /authwall.
 */
export async function goto(page, path) {
  const url = path.startsWith('http') ? path : BASE + path;
  if (!isLinkedInUrl(url)) {
    throw new Error(`Refusing to navigate to "${url}" — only linkedin.com is allowed.`);
  }
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await settle();

  const landed = page.url();
  if (/\/(login|authwall|checkpoint)/.test(landed)) {
    throw new Error(
      landed.includes('checkpoint')
        ? 'LinkedIn is showing a security checkpoint. Stop this server, run ' +
          '`node login.js`, clear the challenge in the visible browser window, then retry.'
        : 'Not logged in to LinkedIn. Stop this server, run `node login.js`, ' +
          'sign in in the browser window that opens, then retry.'
    );
  }
  return landed;
}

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
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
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

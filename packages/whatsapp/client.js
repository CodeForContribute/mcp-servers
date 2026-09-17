import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import wweb from 'whatsapp-web.js';

const { Client, LocalAuth } = wweb;

const HERE = dirname(fileURLToPath(import.meta.url));

/** Where the logged-in session is persisted. Delete this dir to force a re-login. */
export const AUTH_DIR = join(HERE, '.wwebjs_auth');

const CHROME =
  process.env.WHATSAPP_MCP_CHROME ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export function createClient() {
  return new Client({
    authStrategy: new LocalAuth({ dataPath: AUTH_DIR }),
    puppeteer: {
      headless: true,
      executablePath: CHROME,
      // No --no-sandbox: WhatsApp Web is remote content, and the renderer
      // sandbox is the boundary that keeps a page exploit off this machine.
      args: ['--disable-dev-shm-usage', '--disable-gpu'],
    },
  });
}

/**
 * The single-writer lock over the WhatsApp session directory.
 * The mechanism lives in @mcp/shared; this names what it guards.
 */
import { createLock } from '@mcp/shared/lock.js';
import { AUTH_DIR } from './client.js';

export const { acquireLock, releaseLock } = createLock({
  dir: AUTH_DIR,
  name: 'whatsapp-mcp',
  subject: 'The WhatsApp session',
});

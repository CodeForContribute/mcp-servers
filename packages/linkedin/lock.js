/**
 * The single-writer lock over the LinkedIn Chrome profile.
 * The mechanism lives in @mcp/shared; this names what it guards.
 */
import { createLock } from '@mcp/shared/lock.js';
import { PROFILE_DIR } from './browser.js';

export const { acquireLock, releaseLock } = createLock({
  dir: PROFILE_DIR,
  name: 'linkedin-mcp',
  subject: 'The Chrome profile',
});

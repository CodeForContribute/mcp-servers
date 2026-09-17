/**
 * Single-writer lock over a session directory.
 *
 * Chrome's own SingletonLock only guards its profile; it doesn't stop
 * `login.js` and `server.js` from racing each other and leaving a
 * half-written session. Claude Code also spawns one `server.js` per session,
 * so several processes can be alive at once — they're harmless until two of
 * them try to drive the same session.
 *
 * Whoever gets there first wins; everyone else fails fast with a message that
 * names the winner instead of corrupting the profile.
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** A pid we can signal with 0 is still alive; ESRCH means the holder is gone. */
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // alive, just not ours to signal
  }
}

/**
 * Build the lock for one session directory.
 *
 * @param {object} opts
 * @param {string} opts.dir      the directory being guarded
 * @param {string} opts.name     lock filename stem, e.g. 'whatsapp-mcp'
 * @param {string} opts.subject  what to call it in errors, e.g. 'The WhatsApp session'
 */
export function createLock({ dir, name, subject }) {
  const LOCK_FILE = join(dir, `${name}.lock`);

  function readLock() {
    try {
      const raw = JSON.parse(readFileSync(LOCK_FILE, 'utf8'));
      return typeof raw?.pid === 'number' ? raw : null;
    } catch {
      return null; // missing or corrupt — treat as free
    }
  }

  /** Drop the lock if this process is the one holding it. */
  function releaseLock() {
    const held = readLock();
    if (held && held.pid !== process.pid) return; // not ours to remove
    if (existsSync(LOCK_FILE)) {
      try {
        unlinkSync(LOCK_FILE);
      } catch {
        // best effort
      }
    }
  }

  /**
   * Claim the session directory for this process.
   * Throws if another live process already holds it.
   */
  function acquireLock(who) {
    mkdirSync(dir, { recursive: true });

    const held = readLock();
    if (held && held.pid !== process.pid && isAlive(held.pid)) {
      throw new Error(
        `${subject} is already in use by ${held.who} (pid ${held.pid}). ` +
          `Only one process can use ${dir} at a time. ` +
          `Stop that process first, then retry.`
      );
    }

    if (held) releaseLock(); // stale entry from a process that died
    writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, who, at: Date.now() }));

    let released = false;
    const cleanup = () => {
      if (released) return;
      released = true;
      releaseLock();
    };
    process.once('exit', cleanup);
    return cleanup;
  }

  return { acquireLock, releaseLock };
}

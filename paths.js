/**
 * Filesystem confinement for the two tools that touch disk.
 *
 * `download_media` writes a file whose name comes from whoever sent the
 * attachment, and `send_message` reads a file whose path comes from the
 * caller. Neither input is trustworthy: message content reaches this server
 * by way of a model that reads attacker-authored chats, so "the caller asked
 * for it" is not a reason to write outside a known directory or to read
 * ~/.ssh/id_rsa and put it on the wire.
 *
 * Both are therefore confined to an allow-list of roots. Override it with
 * WHATSAPP_MCP_FILE_ROOTS (colon-separated absolute paths).
 */
import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';

const HOME = homedir();

/** Directories the tools may read from and write into. */
export function allowedRoots(mediaDir) {
  const fromEnv = (process.env.WHATSAPP_MCP_FILE_ROOTS || '')
    .split(':')
    .map((p) => p.trim())
    .filter(Boolean);

  const roots = fromEnv.length
    ? fromEnv
    : [mediaDir, join(HOME, 'Downloads'), join(HOME, 'Documents'), join(HOME, 'Desktop'), join(HOME, 'Pictures')];

  // Resolve through symlinks where possible so a link can't alias a root.
  return roots.map((r) => {
    const abs = resolve(r);
    try {
      return realpathSync(abs);
    } catch {
      return abs; // may not exist yet; still a legitimate root
    }
  });
}

/**
 * Resolve `p` through symlinks as far as it exists, then re-append the parts
 * that do not exist yet. A directory the caller wants created still gets
 * checked against the roots, and a symlinked ancestor cannot alias its way out.
 */
function resolveThroughExisting(p) {
  let cur = resolve(p);
  const tail = [];

  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    tail.unshift(basename(cur));
    cur = parent;
  }

  let base;
  try {
    base = realpathSync(cur);
  } catch {
    base = cur;
  }
  return tail.length ? join(base, ...tail) : base;
}

/** Is `target` inside `root` (or equal to it)? Prefix-safe: /a/bc is not in /a/b. */
function within(target, root) {
  return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);
}

/**
 * A path component starting with '.' is how every credential store on this
 * machine hides itself (.ssh, .aws, .wwebjs_auth, .chrome-profile). Nothing
 * these tools legitimately handle lives in one.
 */
function hasHiddenComponent(target, root) {
  const rel = target.slice(root.length);
  return rel.split(sep).filter(Boolean).some((c) => c.startsWith('.'));
}

function describeRoots(roots) {
  return roots.map((r) => `  ${r}`).join('\n');
}

/**
 * Validate a caller-supplied output directory.
 * Returns an absolute path guaranteed to sit inside an allowed root.
 */
export function resolveOutDir(outDir, mediaDir) {
  if (!outDir) return mediaDir;

  if (!isAbsolute(outDir)) {
    throw new Error(`out_dir must be an absolute path; got "${outDir}".`);
  }

  const roots = allowedRoots(mediaDir);
  const target = resolveThroughExisting(outDir);

  const root = roots.find((r) => within(target, r));
  if (!root) {
    throw new Error(
      `Refusing to write to "${outDir}" — it is outside the allowed directories:\n` +
        describeRoots(roots) +
        `\nSet WHATSAPP_MCP_FILE_ROOTS to change this.`
    );
  }
  if (hasHiddenComponent(target, root)) {
    throw new Error(`Refusing to write into a hidden directory: "${outDir}".`);
  }
  return target;
}

/**
 * Reduce a sender-supplied filename to something safe to join onto a directory.
 * Strips any directory part, leading dots, and anything outside a conservative
 * charset. Never returns an empty string.
 */
export function safeFilename(name, fallback) {
  const base = String(name ?? '')
    .replace(/\\/g, '/') // a Windows-style path is a single filename on POSIX
    .split('/')
    .pop();

  const cleaned = (base || '')
    .replace(/[^A-Za-z0-9._ -]/g, '_')
    .replace(/^\.+/, '') // no dotfiles, no ".."
    .trim()
    .slice(0, 120);

  return cleaned || fallback;
}

/** A destination that does not already exist, so a download never clobbers. */
export function uniqueDest(dir, filename) {
  const ext = extname(filename);
  const stem = ext ? filename.slice(0, -ext.length) : filename;

  let candidate = join(dir, filename);
  for (let i = 1; existsSync(candidate) && i < 1000; i++) {
    candidate = join(dir, `${stem}-${i}${ext}`);
  }
  return candidate;
}

/**
 * Validate a caller-supplied file to attach.
 * Returns an absolute path to a regular file inside an allowed root.
 */
export function resolveSendFile(mediaPath, mediaDir) {
  if (!isAbsolute(mediaPath)) {
    throw new Error(`media_path must be an absolute path; got "${mediaPath}".`);
  }

  const roots = allowedRoots(mediaDir);
  let target;
  try {
    target = realpathSync(resolve(mediaPath));
  } catch {
    throw new Error(`No such file: "${mediaPath}".`);
  }

  const root = roots.find((r) => within(target, r));
  if (!root) {
    throw new Error(
      `Refusing to send "${mediaPath}" — it is outside the directories this server may read:\n` +
        describeRoots(roots) +
        `\nMove the file into one of those, or set WHATSAPP_MCP_FILE_ROOTS.`
    );
  }
  if (hasHiddenComponent(target, root)) {
    throw new Error(`Refusing to send a file from a hidden directory: "${mediaPath}".`);
  }
  if (!statSync(target).isFile()) {
    throw new Error(`"${mediaPath}" is not a regular file.`);
  }
  return target;
}

/**
 * MCP server over a logged-in WhatsApp Web session: read chats and messages,
 * and send text or media.
 *
 * Requires a session created by `node login.js` first.
 * stdout is reserved for JSON-RPC — everything else goes to stderr.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import wweb from 'whatsapp-web.js';
import { createClient } from './client.js';
import { applyRuntimePatches } from './patch.js';
import { acquireLock } from './lock.js';
import { resolveOutDir, resolveSendFile, safeFilename, uniqueDest } from './paths.js';

const { MessageMedia } = wweb;

// whatsapp-web.js and puppeteer chatter on stdout would corrupt the protocol.
console.log = (...args) => console.error(...args);

const HERE = dirname(fileURLToPath(import.meta.url));
const READY_TIMEOUT_MS = 120_000;
/** Where downloaded attachments land, unless the caller names a directory. */
const MEDIA_DIR = join(HERE, 'media');
/** How long to let the phone push history after a syncHistory() request. */
const HISTORY_SYNC_WAIT_MS = 6_000;

let clientPromise = null;
let client = null;

/** Boot WhatsApp Web once, lazily, and reuse it for every tool call. */
function getClient() {
  if (clientPromise) return clientPromise;

  // Claude Code spawns one server per session; only the first to actually boot
  // WhatsApp may touch the profile.
  //
  // The lock is taken out here rather than inside the Promise below. A Promise
  // executor runs synchronously, so a `clientPromise = null` written from inside
  // it is immediately overwritten by the outer `clientPromise = new Promise(...)`
  // assignment — which used to cache the rejection forever and make every later
  // call replay the first failure, naming a lock holder that had long since died.
  // Rejecting before anything is cached means the next call genuinely retries.
  let releaseLock;
  try {
    releaseLock = acquireLock('whatsapp-mcp server.js');
  } catch (err) {
    return Promise.reject(err);
  }

  clientPromise = new Promise((resolve, reject) => {
    const c = createClient();
    let timer;

    const fail = (err) => {
      clearTimeout(timer);
      c.destroy().catch(() => {});
      releaseLock();
      clientPromise = null; // async by now, so this assignment sticks
      reject(err);
    };

    // Route the timeout through fail() too: rejecting directly would leave the
    // lock held and the rejected promise cached, wedging the server for good.
    timer = setTimeout(
      () => fail(new Error(`WhatsApp Web did not become ready within ${READY_TIMEOUT_MS / 1000}s.`)),
      READY_TIMEOUT_MS
    );

    c.on('qr', () =>
      fail(
        new Error(
          'Not logged in. Stop this MCP server, run `node login.js` in a terminal, ' +
            'scan the QR code, then try again.'
        )
      )
    );
    c.on('auth_failure', (msg) => fail(new Error(`WhatsApp auth failed: ${msg}`)));
    c.on('ready', async () => {
      clearTimeout(timer);
      try {
        await applyRuntimePatches(c);
      } catch (err) {
        return fail(new Error('Failed to apply WhatsApp compatibility patch: ' + err.message));
      }
      client = c;
      console.error(`[whatsapp-mcp] ready as ${c.info?.pushname ?? 'unknown'}`);
      resolve(c);
    });

    c.initialize().catch(fail);
  });

  return clientPromise;
}

const pad = (n) => String(n).padStart(2, '0');

function formatTimestamp(unixSeconds) {
  const d = new Date(unixSeconds * 1000);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}

/** Non-text messages have an empty body; describe them instead of dropping them. */
function describeBody(msg) {
  const body = (msg.body || '').trim();
  if (msg.hasMedia) return body ? `<${msg.type}> ${body}` : `<${msg.type}>`;
  if (body) return body;
  if (msg.type && msg.type !== 'chat') return `<${msg.type}>`;
  return '<empty>';
}

const text = (s) => ({ content: [{ type: 'text', text: s }] });

const digitsOf = (s) => String(s ?? '').replace(/\D/g, '');
/** The local part of a WhatsApp id: `91555...@c.us` -> `91555...`. */
const idUser = (chat) => String(chat?.id?._serialized ?? '').split('@')[0];
/** Anything of the form `<something>@<domain>` is an id, not a name. */
const looksLikeId = (ref) => /@[a-z.]+$/i.test(ref);

/**
 * Resolve a user-supplied chat reference to a single chat.
 *
 * Accepts a full WhatsApp id, a bare phone number, or a case-insensitive
 * substring of the chat name. WhatsApp now addresses chats by LID
 * (`2082...@lid`) while contacts are still keyed by phone number
 * (`9162...@c.us`), so a plain id comparison misses; contacts carry both
 * identifiers, and we use them to bridge the two namespaces.
 *
 * Returns { chat } or { candidates }.
 */
async function resolveChat(c, ref) {
  const chats = await c.getChats();
  const needle = ref.trim().toLowerCase();

  const byId = chats.find((ch) => ch.id?._serialized?.toLowerCase() === needle);
  if (byId) return { chat: byId };

  // Numeric reference: a phone number or a LID, with or without a domain.
  const refDigits = digitsOf(needle.split('@')[0]);
  if (refDigits.length >= 6) {
    const direct = chats.find((ch) => idUser(ch) === refDigits);
    if (direct) return { chat: direct };

    const aliases = new Set([refDigits]);
    for (const ct of await c.getContacts()) {
      const ids = [digitsOf(String(ct.id?._serialized ?? '').split('@')[0]), digitsOf(ct.number)]
        .filter(Boolean);
      if (ids.includes(refDigits)) ids.forEach((i) => aliases.add(i));
    }
    const bridged = chats.find((ch) => aliases.has(idUser(ch)));
    if (bridged) return { chat: bridged };
  }

  const named = chats.filter((ch) => (ch.name || '').toLowerCase().includes(needle));
  if (named.length === 1) return { chat: named[0] };
  if (named.length > 1) {
    const exact = named.filter((ch) => (ch.name || '').toLowerCase() === needle);
    if (exact.length === 1) return { chat: exact[0] };
    return { candidates: named };
  }
  return { candidates: [] };
}

/** Shared "I couldn't pin this down to one chat" reply. */
function unresolved(chatRef, candidates, suffix = '') {
  if (!candidates.length) {
    return text(
      `No chat matching "${chatRef}"${suffix} Try list_chats or search_contacts to find the right name or id.`
    );
  }
  const list = candidates.map((ch) => `- ${ch.name} — id: ${ch.id._serialized}`).join('\n');
  return text(`"${chatRef}" matches several chats${suffix} Use one of these ids:\n${list}`);
}

/**
 * Can this message actually be quoted? Mirrors the two conditions
 * whatsapp-web.js checks inside its own send path, which it fails silently.
 * Returns 'ok' | 'missing' | 'not-replyable'.
 */
async function quotability(c, messageId) {
  return c.pupPage.evaluate(async (id) => {
    const Msg = window.require('WAWebCollections').Msg;
    let msg = Msg.get(id);
    if (!msg) msg = (await Msg.getMessagesById([id]))?.messages?.[0];
    if (!msg) return 'missing';

    try {
      const ReplyUtils = window.require('WAWebMsgReply');
      const canReply = ReplyUtils ? ReplyUtils.canReplyMsg(msg.unsafe()) : msg.canReply();
      return canReply ? 'ok' : 'not-replyable';
    } catch {
      return 'not-replyable';
    }
  }, messageId);
}

const server = new McpServer({ name: 'whatsapp', version: '1.1.0' });

server.registerTool(
  'list_chats',
  {
    title: 'List WhatsApp chats',
    description:
      'List recent WhatsApp chats, most recently active first, with their names, ids and unread counts.',
    inputSchema: {
      limit: z.number().int().min(1).max(200).default(30).describe('How many chats to return'),
      unread_only: z.boolean().default(false).describe('Only chats with unread messages'),
    },
  },
  async ({ limit, unread_only }) => {
    const c = await getClient();
    let chats = await c.getChats();
    if (unread_only) chats = chats.filter((ch) => ch.unreadCount > 0);

    const lines = chats.slice(0, limit).map((ch) => {
      const kind = ch.isGroup ? 'group' : 'dm';
      const unread = ch.unreadCount ? ` (${ch.unreadCount} unread)` : '';
      const last = ch.timestamp ? formatTimestamp(ch.timestamp) : 'no messages';
      return `${ch.name || '(no name)'} [${kind}] — ${last}${unread} — id: ${ch.id._serialized}`;
    });

    return text(lines.length ? lines.join('\n') : 'No chats found.');
  }
);

server.registerTool(
  'search_contacts',
  {
    title: 'Search WhatsApp contacts',
    description:
      'Find WhatsApp contacts whose name, saved name or phone number matches a query. ' +
      'The id it returns can be passed to get_messages or send_message.',
    inputSchema: {
      query: z.string().min(1).describe('Name or number fragment to search for'),
      limit: z.number().int().min(1).max(100).default(20),
    },
  },
  async ({ query, limit }) => {
    const c = await getClient();
    const needle = query.trim().toLowerCase();
    const contacts = await c.getContacts();

    const matches = contacts
      .filter((ct) => {
        if (ct.isMe) return false;
        const fields = [ct.name, ct.pushname, ct.shortName, ct.number];
        return fields.some((f) => f && String(f).toLowerCase().includes(needle));
      })
      .slice(0, limit)
      .map((ct) => {
        const name = ct.name || ct.pushname || ct.shortName || '(unnamed)';
        return `${name} — ${ct.number ?? 'no number'} — id: ${ct.id._serialized}`;
      });

    return text(matches.length ? matches.join('\n') : `No contacts matching "${query}".`);
  }
);

server.registerTool(
  'get_messages',
  {
    title: 'Get WhatsApp messages',
    description:
      'Fetch recent messages from one WhatsApp chat, oldest first. The chat can be given as a ' +
      'name (or part of one), a phone number, or a full id. Only history already synced to this ' +
      'linked device is available; the reply says so when it returns fewer messages than asked for.',
    inputSchema: {
      chat: z
        .string()
        .min(1)
        .describe('Chat name, part of a name, a phone number, or a full id'),
      limit: z.number().int().min(1).max(500).default(50).describe('How many recent messages to fetch'),
      show_ids: z
        .boolean()
        .default(false)
        .describe('Append each message id, needed for download_media and replies'),
      deep: z
        .boolean()
        .default(false)
        .describe('Ask the phone to sync older history first, then refetch. Slower.'),
      mark_read: z.boolean().default(false).describe('Mark the chat as read after fetching'),
    },
  },
  async ({ chat: chatRef, limit, show_ids, deep, mark_read }) => {
    const c = await getClient();
    const { chat, candidates } = await resolveChat(c, chatRef);
    if (!chat) return unresolved(chatRef, candidates, '.');

    let messages = await chat.fetchMessages({ limit });
    let syncNote = '';

    // WhatsApp Web only holds what the linked device has synced. If we came up
    // short, ask the phone for more and try once more.
    if (deep && messages.length < limit) {
      const before = messages.length;
      try {
        await chat.syncHistory();
        await new Promise((r) => setTimeout(r, HISTORY_SYNC_WAIT_MS));
        messages = await chat.fetchMessages({ limit });
        syncNote =
          messages.length > before
            ? ` History sync added ${messages.length - before} older message(s).`
            : ' History sync returned nothing more; the phone has no older history for this chat.';
      } catch (err) {
        syncNote = ` History sync failed: ${err.message}`;
      }
    }

    // The library only sorts when it has to trim, so messages can come back out
    // of order. Sort by timestamp — note WhatsApp timestamps are whole seconds,
    // so a burst sent within one second stays in the order WhatsApp gives us.
    messages = [...messages].sort((a, b) => a.timestamp - b.timestamp);

    // Group messages need a per-sender lookup; cache it so a long thread
    // doesn't fire one request per message.
    const nameCache = new Map();
    const senderName = async (msg) => {
      if (msg.fromMe) return 'Me';
      if (!chat.isGroup) return chat.name || 'Them';
      const key = msg.author || msg.from;
      if (!nameCache.has(key)) {
        try {
          const contact = await msg.getContact();
          nameCache.set(key, contact.name || contact.pushname || contact.number || key);
        } catch {
          nameCache.set(key, key);
        }
      }
      return nameCache.get(key);
    };

    const lines = [];
    for (const msg of messages) {
      // A media id is the only way to fetch the attachment, so always show it.
      const id = show_ids || msg.hasMedia ? ` [id: ${msg.id?._serialized ?? '?'}]` : '';

      let quote = '';
      if (msg.hasQuotedMsg) {
        const quoted = await msg.getQuotedMessage().catch(() => null);
        const snippet = quoted ? describeBody(quoted).replace(/\s+/g, ' ').slice(0, 40) : '';
        quote = snippet ? `(replying to "${snippet}") ` : '(reply) ';
      }

      lines.push(
        `[${formatTimestamp(msg.timestamp)}] ${await senderName(msg)}: ${quote}${describeBody(msg)}${id}`
      );
    }

    if (mark_read) await chat.sendSeen().catch(() => {});

    const truncated =
      messages.length < limit
        ? ` — this is all the history synced to this device, not necessarily the whole chat` +
          (deep ? '' : '; pass deep:true to ask the phone for more')
        : '';
    const header =
      `Chat: ${chat.name || chat.id._serialized}${chat.isGroup ? ' (group)' : ''} — ` +
      `${lines.length} of up to ${limit} message(s)${truncated}.${syncNote}\n`;

    return text(lines.length ? header + lines.join('\n') : `${header}No messages in this chat.`);
  }
);

server.registerTool(
  'download_media',
  {
    title: 'Download a WhatsApp attachment',
    description:
      'Download the image, video, audio or document attached to one message and save it to disk. ' +
      'Get the message id from get_messages — media messages always show theirs.',
    inputSchema: {
      message_id: z
        .string()
        .min(1)
        .describe('Message id from get_messages, e.g. false_2082...@lid_3EB0...'),
      out_dir: z
        .string()
        .optional()
        .describe(
          `Directory to save into, defaulting to ${MEDIA_DIR}. Must sit inside an ` +
            `allowed directory (see WHATSAPP_MCP_FILE_ROOTS).`
        ),
    },
  },
  async ({ message_id, out_dir }) => {
    // Confine the destination before anything else: a bad out_dir should not
    // cost a WhatsApp Web boot, and must never reach mkdir/writeFile.
    let dir;
    try {
      dir = resolveOutDir(out_dir, MEDIA_DIR);
    } catch (err) {
      return text(`${err.message} Nothing was written.`);
    }

    const c = await getClient();

    const msg = await c.getMessageById(message_id).catch(() => null);
    if (!msg) return text(`No message with id "${message_id}". Re-run get_messages to get a current id.`);
    if (!msg.hasMedia) return text(`Message "${message_id}" has no attachment (type: ${msg.type}).`);

    // A just-sent attachment isn't decryptable for a second or two, and the
    // page-side error is a single minified letter — say something useful.
    let media;
    try {
      media = await msg.downloadMedia();
    } catch (err) {
      return text(
        `Could not download the attachment (${err.message || 'unknown error'}). ` +
          `If the message was just sent, wait a moment and retry; otherwise WhatsApp ` +
          `may have expired the media — open the chat on your phone to restore it.`
      );
    }
    if (!media?.data) {
      return text(
        `Could not download the attachment — WhatsApp may have expired it. ` +
          `Open the chat on your phone to restore it, then retry.`
      );
    }

    // The filename comes from the sender, so it is sanitized too.
    mkdirSync(dir, { recursive: true });

    // Prefer WhatsApp's filename; fall back to the message id plus a mime-derived extension.
    const fromMime = (media.mimetype || '').split('/')[1]?.split(';')[0] || 'bin';
    const safeId = message_id.replace(/[^A-Za-z0-9._-]/g, '_').slice(-40);
    const fallback = `${safeId}.${fromMime}`;
    let name = safeFilename(media.filename || fallback, fallback);
    if (!name.includes('.')) name = `${name}.${fromMime}`;
    // Never clobber an existing file.
    const dest = uniqueDest(dir, name);

    const buf = Buffer.from(media.data, 'base64');
    writeFileSync(dest, buf);

    return text(`Saved ${msg.type} (${media.mimetype}, ${buf.length} bytes) to ${dest}`);
  }
);

server.registerTool(
  'send_message',
  {
    title: 'Send a WhatsApp message',
    description:
      'Send a text and/or an attachment to one WhatsApp chat. This really delivers the message — ' +
      'confirm the recipient and wording with the user first. The chat can be given as a name ' +
      '(or part of one), a phone number, or a full id; a number with no existing thread is ' +
      'checked against WhatsApp before anything is sent.',
    inputSchema: {
      chat: z
        .string()
        .min(1)
        .describe('Chat name, part of a name, a phone number, or a full id'),
      message: z.string().max(4096).optional().describe('The message text, or the media caption'),
      media_path: z
        .string()
        .optional()
        .describe(
          'Absolute path to a file to attach. Must sit inside an allowed directory ' +
            '(by default ~/Downloads, ~/Documents, ~/Desktop, ~/Pictures, or the server media dir).'
        ),
      reply_to: z
        .string()
        .optional()
        .describe('Message id to quote in reply — get it from get_messages with show_ids:true'),
    },
  },
  async ({ chat: chatRef, message, media_path, reply_to }) => {
    if (!message && !media_path) {
      return text('Nothing to send — provide `message`, `media_path`, or both.');
    }

    // An absolute path from the caller is an arbitrary-read primitive unless it
    // is confined; anything sent here leaves the machine. Check before booting.
    let src = null;
    if (media_path) {
      try {
        src = resolveSendFile(media_path, MEDIA_DIR);
      } catch (err) {
        return text(`${err.message} Nothing sent.`);
      }
    }

    const c = await getClient();
    const ref = chatRef.trim();

    const options = {};
    if (reply_to) {
      // whatsapp-web.js drops a quote it can't use and sends the text anyway,
      // so a reply would be silently downgraded to a plain message. Run the
      // library's own two conditions first — the message must resolve AND be
      // replyable, which it isn't until the server acks it.
      const status = await quotability(c, reply_to);
      if (status !== 'ok') {
        const why =
          status === 'missing'
            ? `WhatsApp can't resolve that message id`
            : `WhatsApp won't let it be quoted yet — a message sent in the last few ` +
              `seconds isn't replyable until the server acknowledges it`;
        return text(
          `Cannot quote message "${reply_to}" — ${why}, so the reply would have gone out ` +
            `as a plain message. Nothing sent. Wait a few seconds and retry, re-read the id ` +
            `with get_messages, or drop reply_to to send it unquoted.`
        );
      }
      options.quotedMessageId = reply_to;
    }

    let payload = message ?? '';
    if (media_path) {
      let media;
      try {
        media = MessageMedia.fromFilePath(src);
      } catch (err) {
        return text(`Could not read "${media_path}" — nothing sent. ${err.message}`);
      }
      if (message) options.caption = message;
      payload = media;
    }

    const { chat, candidates } = await resolveChat(c, ref);

    if (chat) {
      await chat.sendMessage(payload, options);
      return text(`Sent to ${chat.name || chat.id._serialized} (${chat.id._serialized}).`);
    }

    // No thread yet: a bare number or a full id can still be addressed directly,
    // but only after WhatsApp confirms the number exists.
    const refDigits = digitsOf(ref.split('@')[0]);
    if (looksLikeId(ref) || refDigits.length >= 6) {
      let target = looksLikeId(ref) ? ref.toLowerCase() : null;

      if (!target) {
        const wid = await c.getNumberId(refDigits).catch(() => null);
        if (!wid?._serialized) {
          return text(
            `${refDigits} is not a WhatsApp account (or is unreachable) — nothing sent.`
          );
        }
        target = wid._serialized;
      }

      await c.sendMessage(target, payload, options);
      return text(`Sent to ${target} (no previous thread).`);
    }

    return unresolved(chatRef, candidates, ' — nothing sent.');
  }
);

async function shutdown() {
  try {
    if (client) await client.destroy();
  } catch {
    // best effort
  }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await server.connect(new StdioServerTransport());
console.error('[whatsapp-mcp] server connected (WhatsApp starts on first tool call)');

/**
 * MCP server over a logged-in WhatsApp Web session: read chats and messages,
 * and send text messages.
 *
 * Requires a session created by `node login.js` first.
 * stdout is reserved for JSON-RPC — everything else goes to stderr.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createClient } from './client.js';
import { applyRuntimePatches } from './patch.js';

// whatsapp-web.js and puppeteer chatter on stdout would corrupt the protocol.
console.log = (...args) => console.error(...args);

const READY_TIMEOUT_MS = 120_000;

let clientPromise = null;
let client = null;

/** Boot WhatsApp Web once, lazily, and reuse it for every tool call. */
function getClient() {
  if (clientPromise) return clientPromise;

  clientPromise = new Promise((resolve, reject) => {
    const c = createClient();
    const timer = setTimeout(() => {
      reject(new Error(`WhatsApp Web did not become ready within ${READY_TIMEOUT_MS / 1000}s.`));
    }, READY_TIMEOUT_MS);

    const fail = (err) => {
      clearTimeout(timer);
      c.destroy().catch(() => {});
      clientPromise = null; // allow a later retry
      reject(err);
    };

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
  if (body) return body;
  if (msg.hasMedia) return `<${msg.type}>`;
  if (msg.type && msg.type !== 'chat') return `<${msg.type}>`;
  return '<empty>';
}

const text = (s) => ({ content: [{ type: 'text', text: s }] });

/**
 * Resolve a user-supplied chat reference to a single chat.
 * Accepts a full WhatsApp id (`91xxxxxxxxxx@c.us`) or a case-insensitive
 * substring of the chat name. Returns { chat } or { candidates }.
 */
async function resolveChat(c, ref) {
  const chats = await c.getChats();
  const needle = ref.trim().toLowerCase();

  const byId = chats.find((ch) => ch.id?._serialized?.toLowerCase() === needle);
  if (byId) return { chat: byId };

  const named = chats.filter((ch) => (ch.name || '').toLowerCase().includes(needle));
  if (named.length === 1) return { chat: named[0] };
  if (named.length > 1) {
    const exact = named.filter((ch) => (ch.name || '').toLowerCase() === needle);
    if (exact.length === 1) return { chat: exact[0] };
    return { candidates: named };
  }
  return { candidates: [] };
}

const server = new McpServer({ name: 'whatsapp', version: '1.0.0' });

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
      'Find WhatsApp contacts whose name, saved name or phone number matches a query. Use this to get the chat id for get_messages.',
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
      'Fetch recent messages from one WhatsApp chat, oldest first. The chat can be given as a name (or part of one) or a full chat id.',
    inputSchema: {
      chat: z.string().min(1).describe('Chat name, part of a name, or a full id like 91XXXXXXXXXX@c.us'),
      limit: z.number().int().min(1).max(500).default(50).describe('How many recent messages to fetch'),
    },
  },
  async ({ chat: chatRef, limit }) => {
    const c = await getClient();
    const { chat, candidates } = await resolveChat(c, chatRef);

    if (!chat) {
      if (!candidates.length) {
        return text(
          `No chat matching "${chatRef}". Try list_chats or search_contacts to find the right name or id.`
        );
      }
      const list = candidates
        .map((ch) => `- ${ch.name} — id: ${ch.id._serialized}`)
        .join('\n');
      return text(`"${chatRef}" matches several chats — call get_messages again with one of these ids:\n${list}`);
    }

    const messages = await chat.fetchMessages({ limit });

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
      lines.push(
        `[${formatTimestamp(msg.timestamp)}] ${await senderName(msg)}: ${describeBody(msg)}`
      );
    }

    const header = `Chat: ${chat.name || chat.id._serialized}${chat.isGroup ? ' (group)' : ''} — ${lines.length} message(s)\n`;
    return text(lines.length ? header + lines.join('\n') : `${header}No messages in this chat.`);
  }
);

server.registerTool(
  'send_message',
  {
    title: 'Send a WhatsApp message',
    description:
      'Send a text message to one WhatsApp chat. This really delivers the message — ' +
      'confirm the recipient and wording with the user first. The chat can be given as a ' +
      'name (or part of one) or a full id; a full id works even if there is no thread yet.',
    inputSchema: {
      chat: z
        .string()
        .min(1)
        .describe('Chat name, part of a name, or a full id like 91XXXXXXXXXX@c.us'),
      message: z.string().min(1).max(4096).describe('The message text to send'),
    },
  },
  async ({ chat: chatRef, message }) => {
    const c = await getClient();
    const ref = chatRef.trim();

    // A full id can be addressed directly, even with no existing thread.
    if (/@(c|g|lid)\.us$/i.test(ref)) {
      await c.sendMessage(ref.toLowerCase(), message);
      return text(`Sent to ${ref}.`);
    }

    const { chat, candidates } = await resolveChat(c, ref);

    if (!chat) {
      if (!candidates.length) {
        return text(
          `No chat matching "${chatRef}" — nothing sent. Try list_chats or search_contacts ` +
            `to find the right name or id.`
        );
      }
      const list = candidates.map((ch) => `- ${ch.name} — id: ${ch.id._serialized}`).join('\n');
      return text(
        `"${chatRef}" matches several chats — nothing sent. Call send_message again with one of these ids:\n${list}`
      );
    }

    await chat.sendMessage(message);
    return text(`Sent to ${chat.name || chat.id._serialized} (${chat.id._serialized}).`);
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

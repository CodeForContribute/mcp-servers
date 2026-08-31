/**
 * MCP server over a logged-in LinkedIn session: messages, jobs, profiles, feed.
 *
 * Requires a session created by `node login.js` first.
 * stdout is reserved for JSON-RPC — everything else goes to stderr.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { launch, newPage, goto, settle, BASE } from './browser.js';
import { acquireLock } from './lock.js';
import { S } from './selectors.js';

// Puppeteer chatter on stdout would corrupt the protocol.
console.log = (...args) => console.error(...args);

let browserPromise = null;
let browser = null;
let releaseLock = null;

/** Boot Chrome once, lazily, and reuse it for every tool call. */
function getBrowser() {
  if (browserPromise) return browserPromise;

  browserPromise = (async () => {
    // Claude Code spawns one server per session; only the first to actually
    // drive Chrome may touch the profile.
    releaseLock = acquireLock('linkedin-mcp server.js');
    try {
      const b = await launch({ headful: process.env.LINKEDIN_MCP_HEADFUL === '1' });
      browser = b;
      console.error('[linkedin-mcp] chrome ready');
      return b;
    } catch (err) {
      releaseLock?.();
      browserPromise = null; // allow a later retry
      throw err;
    }
  })();

  return browserPromise;
}

/** Run `fn` with a fresh page, always closing it. */
async function withPage(fn) {
  const b = await getBrowser();
  const page = await newPage(b);
  try {
    return await fn(page);
  } finally {
    await page.close().catch(() => {});
  }
}

const text = (s) => ({ content: [{ type: 'text', text: s }] });
const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();

/** Wait for any one of a list of selectors; returns the one that matched. */
async function waitAny(page, candidates, { timeout = 20_000, label = 'element' } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    for (const sel of candidates) {
      const found = await page.$(sel);
      if (found) return sel;
    }
    await settle(500);
  }
  throw new Error(
    `Couldn't find ${label} on the page — LinkedIn has probably changed its markup. ` +
      `Update the matching entry in selectors.js.`
  );
}

const server = new McpServer({ name: 'linkedin', version: '1.0.0' });

/* ------------------------------------------------------------------ messages */

server.registerTool(
  'list_conversations',
  {
    title: 'List LinkedIn conversations',
    description: 'List recent LinkedIn message threads, most recent first, with the other party and a snippet.',
    inputSchema: {
      limit: z.number().int().min(1).max(50).default(20).describe('How many threads to return'),
    },
  },
  async ({ limit }) =>
    withPage(async (page) => {
      await goto(page, '/messaging/');
      await waitAny(page, S.conversationItem, { label: 'the conversation list' });

      const rows = await page.evaluate(
        (sel) => {
          const pick = (root, cands) => {
            for (const c of cands) {
              const el = root.querySelector(c);
              if (el && el.innerText && el.innerText.trim()) return el.innerText.trim();
            }
            return '';
          };
          const items = document.querySelectorAll(sel.conversationItem.join(','));
          return [...items].map((el) => ({
            name: pick(el, sel.conversationName),
            snippet: pick(el, sel.conversationSnippet),
            when: pick(el, sel.conversationTime),
          }));
        },
        S
      );

      const lines = rows
        .filter((r) => r.name)
        .slice(0, limit)
        .map((r) => `${r.name}${r.when ? ` — ${r.when}` : ''}: ${r.snippet || '(no preview)'}`);

      return text(lines.length ? lines.join('\n') : 'No conversations found.');
    })
);

server.registerTool(
  'get_messages',
  {
    title: 'Read a LinkedIn conversation',
    description:
      'Open the conversation with a person (matched on the name shown in your inbox) and read it, oldest first.',
    inputSchema: {
      person: z.string().min(1).describe('Name, or part of one, as it appears in your inbox'),
      limit: z.number().int().min(1).max(200).default(40).describe('How many recent messages'),
    },
  },
  async ({ person, limit }) =>
    withPage(async (page) => {
      await goto(page, '/messaging/');
      await waitAny(page, S.conversationItem, { label: 'the conversation list' });

      const opened = await page.evaluate(
        (sel, needle) => {
          const pick = (root, cands) => {
            for (const c of cands) {
              const el = root.querySelector(c);
              if (el && el.innerText && el.innerText.trim()) return el.innerText.trim();
            }
            return '';
          };
          const items = [...document.querySelectorAll(sel.conversationItem.join(','))];
          const match = items.find((el) =>
            pick(el, sel.conversationName).toLowerCase().includes(needle.toLowerCase())
          );
          if (!match) {
            return {
              ok: false,
              names: items.map((el) => pick(el, sel.conversationName)).filter(Boolean).slice(0, 25),
            };
          }
          (match.querySelector('a, button') || match).click();
          return { ok: true, name: pick(match, sel.conversationName) };
        },
        S,
        person
      );

      if (!opened.ok) {
        return text(
          `No conversation matching "${person}". Visible threads:\n` +
            opened.names.map((n) => `- ${n}`).join('\n')
        );
      }

      await settle(2500);
      await waitAny(page, S.messageItem, { label: 'the message thread' });

      const msgs = await page.evaluate(
        (sel) => {
          const pick = (root, cands) => {
            for (const c of cands) {
              const el = root.querySelector(c);
              if (el && el.innerText && el.innerText.trim()) return el.innerText.trim();
            }
            return '';
          };
          const items = document.querySelectorAll(sel.messageItem.join(','));
          let lastSender = '';
          return [...items].map((el) => {
            const sender = pick(el, sel.messageSender) || lastSender;
            if (sender) lastSender = sender;
            return { sender, body: pick(el, sel.messageBody), when: pick(el, sel.messageTime) };
          });
        },
        S
      );

      const lines = msgs
        .filter((m) => m.body)
        .slice(-limit)
        .map((m) => `${m.when ? `[${m.when}] ` : ''}${m.sender || '?'}: ${m.body}`);

      return text(
        `Conversation with ${opened.name} — ${lines.length} message(s)\n` +
          (lines.join('\n') || 'No messages in this thread.')
      );
    })
);

server.registerTool(
  'send_message',
  {
    title: 'Send a LinkedIn message',
    description:
      'Send a message in an existing LinkedIn conversation. This really delivers it — confirm the ' +
      'recipient and wording with the user first.',
    inputSchema: {
      person: z.string().min(1).describe('Name, or part of one, as it appears in your inbox'),
      message: z.string().min(1).max(8000).describe('The message text'),
    },
  },
  async ({ person, message }) =>
    withPage(async (page) => {
      await goto(page, '/messaging/');
      await waitAny(page, S.conversationItem, { label: 'the conversation list' });

      const opened = await page.evaluate(
        (sel, needle) => {
          const pick = (root, cands) => {
            for (const c of cands) {
              const el = root.querySelector(c);
              if (el && el.innerText && el.innerText.trim()) return el.innerText.trim();
            }
            return '';
          };
          const items = [...document.querySelectorAll(sel.conversationItem.join(','))];
          const matches = items.filter((el) =>
            pick(el, sel.conversationName).toLowerCase().includes(needle.toLowerCase())
          );
          if (matches.length !== 1) {
            return {
              ok: false,
              count: matches.length,
              names: matches.map((el) => pick(el, sel.conversationName)),
            };
          }
          (matches[0].querySelector('a, button') || matches[0]).click();
          return { ok: true, name: pick(matches[0], sel.conversationName) };
        },
        S,
        person
      );

      if (!opened.ok) {
        return text(
          opened.count === 0
            ? `No conversation matching "${person}" — nothing sent.`
            : `"${person}" matches ${opened.count} threads — nothing sent. Be more specific:\n` +
                opened.names.map((n) => `- ${n}`).join('\n')
        );
      }

      await settle(2500);
      const box = await waitAny(page, S.composeBox, { label: 'the message box' });
      await page.click(box);
      await page.type(box, message, { delay: 25 });
      await settle(600);

      const send = await waitAny(page, S.sendButton, { label: 'the send button' });
      const disabled = await page.$eval(send, (b) => b.disabled === true).catch(() => false);
      if (disabled) {
        return text('The send button stayed disabled — nothing sent. LinkedIn may not have registered the text.');
      }
      await page.click(send);
      await settle(2000);

      return text(`Sent to ${opened.name}.`);
    })
);

/* ---------------------------------------------------------------------- jobs */

server.registerTool(
  'search_jobs',
  {
    title: 'Search LinkedIn jobs',
    description: 'Search LinkedIn job postings by keywords and optional location.',
    inputSchema: {
      keywords: z.string().min(1).describe('e.g. "senior backend engineer java"'),
      location: z.string().optional().describe('e.g. "Bengaluru, Karnataka, India"'),
      limit: z.number().int().min(1).max(50).default(15),
    },
  },
  async ({ keywords, location, limit }) =>
    withPage(async (page) => {
      const q = new URLSearchParams({ keywords });
      if (location) q.set('location', location);
      await goto(page, `/jobs/search/?${q}`);
      await waitAny(page, S.jobCard, { label: 'job results' });
      await settle(1500);

      const jobs = await page.evaluate(
        (sel) => {
          const pick = (root, cands) => {
            for (const c of cands) {
              const el = root.querySelector(c);
              if (el && el.innerText && el.innerText.trim()) return el.innerText.trim();
            }
            return '';
          };
          return [...document.querySelectorAll(sel.jobCard.join(','))].map((el) => {
            const link = el.querySelector('a[href*="/jobs/view/"]');
            return {
              title: pick(el, sel.jobCardTitle),
              company: pick(el, sel.jobCardCompany),
              location: pick(el, sel.jobCardLocation),
              url: link ? link.href.split('?')[0] : '',
            };
          });
        },
        S
      );

      const lines = jobs
        .filter((j) => j.title)
        .slice(0, limit)
        .map((j) => `${j.title} — ${j.company || '?'}${j.location ? ` · ${j.location}` : ''}\n  ${j.url}`);

      return text(lines.length ? lines.join('\n') : `No jobs found for "${keywords}".`);
    })
);

server.registerTool(
  'get_job',
  {
    title: 'Read a LinkedIn job posting',
    description: 'Fetch the full description of one job posting by its URL or numeric id.',
    inputSchema: {
      job: z.string().min(1).describe('A /jobs/view/ URL or the numeric job id'),
    },
  },
  async ({ job }) =>
    withPage(async (page) => {
      const url = /^\d+$/.test(job.trim()) ? `${BASE}/jobs/view/${job.trim()}/` : job.trim();
      await goto(page, url);
      await waitAny(page, S.jobTitle, { label: 'the job posting' });

      const detail = await page.evaluate(
        (sel) => {
          const pick = (root, cands) => {
            for (const c of cands) {
              const el = root.querySelector(c);
              if (el && el.innerText && el.innerText.trim()) return el.innerText.trim();
            }
            return '';
          };
          return {
            title: pick(document, sel.jobTitle),
            company: pick(document, sel.jobCompany),
            description: pick(document, sel.jobDescription),
          };
        },
        S
      );

      return text(
        `${detail.title}${detail.company ? ` — ${detail.company}` : ''}\n\n${
          detail.description || '(description not found)'
        }`
      );
    })
);

/* ------------------------------------------------------------------ profiles */

server.registerTool(
  'get_profile',
  {
    title: 'Read a LinkedIn profile',
    description: 'Read a profile by its /in/ URL or vanity slug: name, headline, location and section text.',
    inputSchema: {
      profile: z.string().min(1).describe('A linkedin.com/in/<slug> URL, or just the slug'),
    },
  },
  async ({ profile }) =>
    withPage(async (page) => {
      const slug = profile.includes('linkedin.com')
        ? profile.trim()
        : `${BASE}/in/${profile.trim().replace(/^\/+|\/+$/g, '')}/`;
      await goto(page, slug);
      await waitAny(page, S.profileName, { label: 'the profile header' });

      const data = await page.evaluate(
        (sel) => {
          const pick = (root, cands) => {
            for (const c of cands) {
              const el = root.querySelector(c);
              if (el && el.innerText && el.innerText.trim()) return el.innerText.trim();
            }
            return '';
          };
          const sections = [...document.querySelectorAll('section')]
            .map((s) => (s.innerText || '').replace(/\s+\n/g, '\n').trim())
            .filter((t) => t.length > 60)
            .slice(0, 8);
          return {
            name: pick(document, sel.profileName),
            headline: pick(document, sel.profileHeadline),
            location: pick(document, sel.profileLocation),
            sections,
          };
        },
        S
      );

      return text(
        [
          data.name,
          data.headline,
          data.location,
          '',
          ...data.sections.map((s) => s.slice(0, 1200)),
        ]
          .filter(Boolean)
          .join('\n')
      );
    })
);

server.registerTool(
  'list_connections',
  {
    title: 'List LinkedIn connections',
    description: 'List your connections, most recently added first.',
    inputSchema: { limit: z.number().int().min(1).max(100).default(25) },
  },
  async ({ limit }) =>
    withPage(async (page) => {
      await goto(page, '/mynetwork/invite-connect/connections/');
      await waitAny(page, S.connectionCard, { label: 'your connections list' });
      await settle(1200);

      const rows = await page.evaluate(
        (sel) => {
          const pick = (root, cands) => {
            for (const c of cands) {
              const el = root.querySelector(c);
              if (el && el.innerText && el.innerText.trim()) return el.innerText.trim();
            }
            return '';
          };
          return [...document.querySelectorAll(sel.connectionCard.join(','))].map((el) => ({
            name: pick(el, sel.connectionName),
            occupation: pick(el, sel.connectionOccupation),
          }));
        },
        S
      );

      const lines = rows
        .filter((r) => r.name)
        .slice(0, limit)
        .map((r) => `${r.name}${r.occupation ? ` — ${r.occupation}` : ''}`);

      return text(lines.length ? lines.join('\n') : 'No connections found.');
    })
);

server.registerTool(
  'list_invitations',
  {
    title: 'List pending LinkedIn invitations',
    description: 'List connection invitations waiting on you. Read-only — it does not accept or ignore them.',
    inputSchema: { limit: z.number().int().min(1).max(100).default(25) },
  },
  async ({ limit }) =>
    withPage(async (page) => {
      await goto(page, '/mynetwork/invitation-manager/');
      await settle(2000);

      const rows = await page.evaluate(
        (sel) => {
          const pick = (root, cands) => {
            for (const c of cands) {
              const el = root.querySelector(c);
              if (el && el.innerText && el.innerText.trim()) return el.innerText.trim();
            }
            return '';
          };
          return [...document.querySelectorAll(sel.invitationCard.join(','))].map((el) => ({
            name: pick(el, sel.invitationName),
            subtitle: pick(el, sel.invitationSubtitle),
          }));
        },
        S
      );

      const lines = rows
        .filter((r) => r.name)
        .slice(0, limit)
        .map((r) => `${r.name}${r.subtitle ? ` — ${r.subtitle}` : ''}`);

      return text(lines.length ? lines.join('\n') : 'No pending invitations.');
    })
);

/* ---------------------------------------------------------------------- feed */

server.registerTool(
  'read_feed',
  {
    title: 'Read the LinkedIn feed',
    description: 'Read the top of your LinkedIn feed: author and post text.',
    inputSchema: { limit: z.number().int().min(1).max(30).default(10) },
  },
  async ({ limit }) =>
    withPage(async (page) => {
      await goto(page, '/feed/');
      await waitAny(page, S.feedPost, { label: 'the feed' });
      await settle(1500);

      const posts = await page.evaluate(
        (sel) => {
          const pick = (root, cands) => {
            for (const c of cands) {
              const el = root.querySelector(c);
              if (el && el.innerText && el.innerText.trim()) return el.innerText.trim();
            }
            return '';
          };
          return [...document.querySelectorAll(sel.feedPost.join(','))].map((el) => ({
            author: pick(el, sel.feedAuthor),
            body: pick(el, sel.feedText),
          }));
        },
        S
      );

      const lines = posts
        .filter((p) => p.author || p.body)
        .slice(0, limit)
        .map((p, i) => `${i + 1}. ${p.author || '?'}\n   ${(p.body || '(no text)').slice(0, 600)}`);

      return text(lines.length ? lines.join('\n\n') : 'No posts found.');
    })
);

server.registerTool(
  'create_post',
  {
    title: 'Publish a LinkedIn post',
    description:
      'Publish a text post to your LinkedIn feed. This is public and really posts — confirm the exact ' +
      'wording with the user first.',
    inputSchema: {
      body: z.string().min(1).max(3000).describe('The post text'),
    },
  },
  async ({ body }) =>
    withPage(async (page) => {
      await goto(page, '/feed/');
      const trigger = await waitAny(page, S.postTrigger, { label: 'the "Start a post" button' });
      await page.click(trigger);
      await settle(2000);

      const editor = await waitAny(page, S.postEditor, { label: 'the post editor' });
      await page.click(editor);
      await page.type(editor, body, { delay: 15 });
      await settle(800);

      const submit = await waitAny(page, S.postSubmit, { label: 'the Post button' });
      const disabled = await page.$eval(submit, (b) => b.disabled === true).catch(() => false);
      if (disabled) {
        return text('The Post button stayed disabled — nothing published.');
      }
      await page.click(submit);
      await settle(3000);

      return text('Published to your LinkedIn feed.');
    })
);

async function shutdown() {
  try {
    if (browser) await browser.close();
  } catch {
    // best effort
  }
  releaseLock?.();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await server.connect(new StdioServerTransport());
console.error('[linkedin-mcp] server connected (Chrome starts on first tool call)');

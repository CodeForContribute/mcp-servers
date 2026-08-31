/**
 * MCP server over a logged-in LinkedIn session: messages, jobs, profiles, feed.
 *
 * Requires a session created by `node login.js` first.
 * stdout is reserved for JSON-RPC — everything else goes to stderr.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { launch, newPage, goto, settle, linkedInUrl } from './browser.js';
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
        .filter((m, i, arr) => i === 0 || m.body !== arr[i - 1].body)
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
      const eventsBefore = await page.evaluate(
        (sels) => document.querySelectorAll(sels.join(',')).length,
        S.messageItem
      );

      await page.click(box);

      // The composer keeps drafts between visits; anything left there would be
      // prefixed to this message.
      await page.$eval(box, (el) => {
        el.focus();
        document.execCommand('selectAll', false, null);
      });
      await page.keyboard.press('Backspace');
      await settle(400);

      // Enter SENDS in LinkedIn's composer, so typing a multi-line string with
      // page.type would fire the message off one line at a time. Type each line
      // and use Shift+Enter for the breaks. The low per-key delay also keeps the
      // typing window short, so a long message can't outrun the page timeout.
      const lines = message.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (i > 0) {
          await page.keyboard.down('Shift');
          await page.keyboard.press('Enter');
          await page.keyboard.up('Shift');
        }
        if (lines[i]) await page.type(box, lines[i], { delay: 5 });
      }
      await settle(800);

      // Confirm the composer actually holds the whole message before sending.
      const typed = await page.$eval(box, (el) => (el.innerText || '').trim().length).catch(() => 0);
      if (typed < Math.floor(message.replace(/\n/g, '').length * 0.8)) {
        return text(
          `Only ${typed} of ~${message.length} characters reached the composer — nothing sent. ` +
            `Retry, or send it by hand.`
        );
      }

      // Enter is the composer's native send gesture. Clicking the Send button
      // alone reports success but does not always actually deliver, so press
      // Enter first and fall back to the button.
      await page.keyboard.press('Enter');
      await settle(2500);

      // An emptied composer is NOT proof of delivery: on InMail threads the box
      // clears while nothing is sent. The only trustworthy signal is the thread
      // gaining a message.
      const countEvents = async () =>
        page.evaluate((sels) => document.querySelectorAll(sels.join(',')).length, S.messageItem);

      const emptied = async () =>
        (await page.$eval(box, (el) => (el.innerText || '').trim().length).catch(() => 1)) === 0;

      if (!(await emptied())) {
        const send = await waitAny(page, S.sendButton, { label: 'the send button' });
        const disabled = await page.$eval(send, (b) => b.disabled === true).catch(() => false);
        if (!disabled) {
          await page.click(send);
          await settle(2500);
        }
      }

      if (!(await emptied())) {
        return text(
          `Could not send to ${opened.name} — the text is still sitting in the composer. ` +
            `Nothing was delivered; the draft is there if you want to send it by hand.`
        );
      }

      // Confirm the thread actually grew. Known failure: LinkedIn InMail threads
      // accept the text, clear the composer, and deliver nothing.
      await settle(1500);
      if ((await countEvents()) <= eventsBefore) {
        return text(
          `NOT sent to ${opened.name}. The composer accepted the text and cleared, but the ` +
            `thread gained no message — this is what LinkedIn InMail threads do, and a reply ` +
            `there has to be sent by hand (or via its "Yes, interested…" quick reply).`
        );
      }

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
        .map((j) => {
          // The title element carries a visually-hidden a11y copy, so its text
          // is "Title\nTitle with verification". Keep the first line.
          const title = j.title.split('\n')[0].replace(/\s+with verification$/i, '').trim();
          return `${title} — ${j.company || '?'}${j.location ? ` · ${j.location}` : ''}\n  ${j.url}`;
        });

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
  async ({ job }) => {
    // `job` is caller-supplied: accept a numeric id or a linkedin.com job URL,
    // never an arbitrary address for this logged-in browser to fetch. Checked
    // before the browser starts, so a bad URL costs nothing.
    let url;
    try {
      url = linkedInUrl(job, '/jobs/view/', { slug: /^\d{1,20}$/ });
    } catch (err) {
      return text(err.message);
    }

    return withPage(async (page) => {
      await goto(page, url);
      await settle(3500);

      // The posting has no h1 and hashed classes; the tab title carries
      // "<role> | <company> | LinkedIn" and the body sits under an
      // "About the job" heading.
      const detail = await page.evaluate(() => {
        const main = document.querySelector('main');
        let description = '';
        if (main) {
          for (const h of main.querySelectorAll('h2')) {
            if (/about the job/i.test(h.innerText || '')) {
              const sec = h.closest('section') || h.parentElement;
              description = (sec?.innerText || '').trim();
              break;
            }
          }
          if (!description) {
            // Fall back to the largest text block on the page.
            const blocks = [...main.querySelectorAll('section,div')]
              .map((e) => (e.innerText || '').trim())
              .filter((t) => t.length > 400)
              .sort((a, b) => b.length - a.length);
            description = blocks[0] || '';
          }
        }
        return { title: document.title, description };
      });

      const [role, company] = (detail.title || '')
        .replace(/\s*\|\s*LinkedIn\s*$/, '')
        .split('|')
        .map((s) => s.trim());

      // The section wrapping "About the job" also contains the apply chrome;
      // keep only what follows the heading.
      let body = detail.description || '';
      const at = body.search(/^About the job\s*$/m);
      if (at >= 0) body = body.slice(at).replace(/^About the job\s*/m, '').trim();

      return text(
        `${role || '(title not found)'}${company ? ` — ${company}` : ''}\n\n${
          body || '(description not found)'
        }`
      );
    });
  }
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
  async ({ profile }) => {
    // A substring test for "linkedin.com" matched http://evil.tld/?x=linkedin.com;
    // parse the URL and allow-list its host instead. Checked before launch.
    let url;
    try {
      url = linkedInUrl(profile, '/in/');
    } catch (err) {
      return text(err.message);
    }

    return withPage(async (page) => {
      await goto(page, url);
      await settle(4000);

      // Profile pages use hashed classes and carry no h1, so read the document
      // title for the name and key each section off its own h2 heading.
      const data = await page.evaluate(() => {
        const main = document.querySelector('main');
        if (!main) return null;
        const secs = [...main.querySelectorAll('section')];
        const header = secs.length ? (secs[0].innerText || '').trim() : '';

        const named = [];
        const seen = new Set();
        for (const sec of secs) {
          const h = sec.querySelector('h2');
          if (!h) continue;
          const heading = (h.innerText || '').trim();
          const body = (sec.innerText || '').trim();
          if (!heading || seen.has(heading)) continue;
          if (body.length < heading.length + 30) continue;
          seen.add(heading);
          named.push({ heading, body });
        }
        return { title: document.title, header, named };
      });

      if (!data) return text('Could not read the profile page — no <main> element found.');

      const name = (data.title || '').replace(/\s*\|\s*LinkedIn\s*$/, '').trim();
      const wanted = /^(about|experience|education|featured|skills|licenses|projects|honors)/i;
      const sections = data.named
        .filter((s) => wanted.test(s.heading))
        .map((s) => `## ${s.heading}\n${s.body.slice(0, 1500)}`);

      return text(
        [name, '', data.header.slice(0, 400), '', ...sections].filter(Boolean).join('\n')
      );
    });
  }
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
      await settle(4000);

      // Class names here are hashed per build; profile links are not.
      const rows = await page.evaluate(() => {
        const main = document.querySelector('main');
        if (!main) return [];
        const seen = new Set();
        const out = [];
        for (const a of main.querySelectorAll('a[href*="/in/"]')) {
          const href = (a.getAttribute('href') || '').split('?')[0];
          const lines = (a.innerText || '')
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean);
          if (!href || !lines.length || seen.has(href)) continue;
          seen.add(href);
          out.push({
            name: lines[0],
            occupation: lines.slice(1).join(' ').slice(0, 120),
            url: href,
          });
        }
        return out;
      });

      const lines = rows
        .slice(0, limit)
        .map((r) => `${r.name}${r.occupation ? ` — ${r.occupation}` : ''}\n  ${r.url}`);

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
      await settle(3000);
      await page.evaluate(() => window.scrollBy(0, 1500));
      await settle(2500);

      // The feed's class names are hashed per build and its action buttons are
      // icons, so neither is matchable. Each post does carry a "Feed post"
      // label in the text, which is what we split on.
      const posts = await page.evaluate(() => {
        const main = document.querySelector('main');
        if (!main) return [];
        const raw = main.innerText || '';
        const start = raw.search(/^Sort by/m);
        const tail = start >= 0 ? raw.slice(start) : raw;

        return tail
          .split(/\n(?=Feed post\b)/g)
          .slice(1)
          .map((chunk) => {
            const lines = chunk
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean)
              .filter((l) => l !== 'Feed post');
            // Drop social-proof lines: "<name> likes this", "<name> reposted
            // this", "<name> follows this page". They all end in "this[ page]",
            // which an author line effectively never does.
            while (lines.length && /\bthis( page)?$/i.test(lines[0])) lines.shift();
            const author = lines.shift() || '';
            return { author, body: lines.join(' ') };
          })
          .filter((p) => p.author && p.body.length > 40);
      });

      const lines = posts
        .slice(0, limit)
        .map((p, i) => `${i + 1}. ${p.author}\n   ${p.body.slice(0, 600)}`);

      return text(
        lines.length
          ? lines.join('\n\n')
          : 'No posts found — the feed may still be loading, or LinkedIn changed its structure again.'
      );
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
      // Go straight to the composer. The old "Start a post" trigger on /feed/ is
      // now a div with per-build hashed classes, so clicking it by class breaks;
      // this URL redirects to /sharing/compose and skips the trigger entirely.
      await goto(page, '/feed/?shareActive=true');
      await settle(4000);

      const editor = await waitAny(page, S.postEditor, { label: 'the post editor' });
      await page.click(editor);

      // Enter is a newline in the post editor (unlike the message composer), so
      // the body can be typed in one go.
      await page.type(editor, body, { delay: 5 });
      await settle(1000);

      const typed = await page.$eval(editor, (el) => (el.innerText || '').trim().length).catch(() => 0);
      if (typed < Math.floor(body.length * 0.8)) {
        return text(`Only ${typed} of ~${body.length} characters reached the editor — nothing published.`);
      }

      // The Post button's classes are hashed per build; its label is not.
      const clicked = await page.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find(
          (b) => b.offsetParent && /^post$/i.test((b.innerText || '').trim()) && !b.disabled
        );
        if (!btn) return false;
        btn.click();
        return true;
      });
      if (!clicked) {
        return text('The Post button stayed disabled or was not found — nothing published.');
      }
      await settle(4000);

      // Publishing tears the composer down. If the editor is still sitting there
      // with the text in it, nothing went out.
      const stillOpen = await page
        .$eval(S.postEditor[0], (el) => (el.innerText || '').trim().length > 0)
        .catch(() => false);
      if (stillOpen) {
        return text('NOT published — the text is still in the composer.');
      }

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

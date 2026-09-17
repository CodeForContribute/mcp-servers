# linkedin-mcp

An MCP server that exposes your own LinkedIn account to Claude Code by driving a
logged-in Chrome session (`puppeteer-core` + your system Chrome).

## Caveat — read this first

LinkedIn has **no public API** for your messages, feed, or arbitrary profiles, so
this drives the website the way a browser does. That is against LinkedIn's User
Agreement, and LinkedIn is considerably more aggressive than most sites about
detecting automation: accounts doing this get rate-limited, challenged, or
restricted. Keep the volume low and human-paced. Personal account only.

## Setup

```sh
npm install
node login.js        # a real Chrome window opens — sign in yourself
```

`login.js` never types or reads your credentials; it opens the sign-in page and
waits until LinkedIn considers you signed in. Handle 2FA and any security
checkpoint yourself in that window. The session persists in `.chrome-profile/`.

Only one process may use that profile at a time, so don't run `login.js` while
Claude Code is using the LinkedIn tools — `lock.js` will stop you with a clear
message rather than corrupting the profile.

## Tools

| Tool | Purpose |
| --- | --- |
| `list_conversations` | Recent message threads with the other party and a snippet |
| `get_messages` | Read one conversation, oldest first |
| `send_message` | Send a message in an existing conversation |
| `search_jobs` | Search postings by keywords and location |
| `get_job` | Full description of one posting, by URL or id |
| `get_profile` | Read a profile by `/in/` URL or slug |
| `list_connections` | Your connections, most recent first |
| `list_invitations` | Pending connection invitations (read-only) |
| `read_feed` | Top of your feed: author and post text |
| `create_post` | Publish a text post to your feed |

`send_message` and `create_post` really send and really publish — there is no
draft or undo, and a post is public. Confirm wording before calling them.
`send_message` refuses when the name matches zero or several threads rather than
guessing.

**Tested:** all eight read-only tools verified working against a live account
(2026-08-31). `send_message` and `create_post` are deliberately untested — doing
so would mean writing to a real inbox and a real public feed.

## Two kinds of page, two extraction strategies

Verified against a live account on 2026-08-31. LinkedIn is mid-migration and the
two halves need different handling:

**Stable class names** — messaging and job *search*. These still use semantic
classes (`.msg-conversation-listitem`, `.job-card-container`), so those tools
select on them. Those selectors live in `selectors.js` as ordered candidate
lists; when a tool reports "couldn't find X on the page", inspect the page and
add the new class there.

**Hashed class names** — feed, profile, job detail, connections. These now ship
classes like `_596b43a0` that change every build, and carry **no `h1` at all**.
Class selectors are worthless here, so those four tools key off structure and
semantics instead, which survives a reskin:

| Tool | What it keys off |
| --- | --- |
| `get_profile` | `document.title` for the name; each `section` keyed by its own `h2` |
| `get_job` | `document.title` (`<role> \| <company> \| LinkedIn`); body under the "About the job" heading |
| `list_connections` | `main a[href*="/in/"]`, deduped by href |
| `read_feed` | `main.innerText` split on the "Feed post" label — the feed's action buttons are icons with no text |

If LinkedIn migrates messaging and job search to hashed classes too, those tools
will need the same treatment rather than new selectors.

Two deliberate choices you should keep:

- **No `eval` inside `page.evaluate`.** LinkedIn's CSP blocks it. Helpers are
  defined inline in each evaluated function instead.
- **`puppeteer-core` against system Chrome**, not bundled Chromium — it skips a
  ~150MB download and a real Chrome build is less likely to be flagged.

## Notes

- Chrome boots lazily on the first tool call and takes a few seconds; later calls
  reuse it.
- `LINKEDIN_MCP_HEADFUL=1` runs with a visible window — useful when debugging a
  selector or clearing a challenge.
- Override Chrome with `LINKEDIN_MCP_CHROME=/path/to/chrome`.
- Register with Claude Code at user scope:
  `claude mcp add --scope user linkedin -- node ~/linkedin-mcp/server.js`

## Ad-hoc use without Claude Code

```sh
node call.js list_conversations '{"limit":10}'
node call.js search_jobs '{"keywords":"backend engineer","location":"Bengaluru"}'
```

# mcp-servers

MCP servers for the accounts this machine is logged into.

| Package | Talks to | Auth |
|---|---|---|
| `packages/whatsapp` | WhatsApp Web, via `whatsapp-web.js` | A logged-in session in `.wwebjs_auth` (QR scan once) |
| `packages/instagram` | Instagram Graph API | Token in the macOS Keychain, service `instagram-graph-token` |
| `packages/linkedin` | LinkedIn, via a Puppeteer-driven Chrome profile | A logged-in profile in `.chrome-profile` |

These were three repos. They shared a CLI harness and a single-writer lock
almost verbatim, so a fix in one never reached the other two. Both now live in
`shared/` and the servers keep their own thin wrappers.

## Setup

```sh
npm install          # one install for all three; deps are hoisted
```

Then, per server, whichever apply:

```sh
npm run whatsapp:login    # scan the QR code once
npm run instagram:setup   # prints how to obtain and store a Graph API token
npm run linkedin:login    # log in once in the managed Chrome profile
```

## Running one by hand

```sh
npm run whatsapp          # or: instagram, linkedin
```

Each package also has a `call.js` for invoking a single tool without Claude
Code, which is the fastest way to see whether a server is healthy:

```sh
node packages/whatsapp/call.js list_chats '{"limit":10}'
node packages/instagram/call.js whoami '{}'
node packages/linkedin/call.js list_conversations '{"limit":10}'
```

Run `node packages/<name>/call.js` with no arguments for examples.

## Wiring into Claude Code

The servers are registered in `~/.claude.json` under `mcpServers`, pointing at
`packages/<name>/server.js`. Changing a path there needs a Claude Code restart
to take effect.

## The single-writer lock

WhatsApp and LinkedIn each drive one session directory, and Claude Code spawns
one `server.js` per session. `shared/lock.js` makes the first process the owner
and every later one fail fast with a message naming the holder, rather than two
processes corrupting a profile between them.

The practical consequence: **one client at a time.** A long-running process
that holds the session blocks Claude Code's MCP for as long as it runs. Serving
these over HTTP from a single daemon is the fix; it isn't built yet.

## Session state is not in git

`.wwebjs_auth/`, `.wwebjs_cache/`, `.chrome-profile/` and `media/` are ignored.
They are live logged-in sessions — treat them like credentials. Copying the
repo does not copy the logins, and deleting those directories means logging in
again.

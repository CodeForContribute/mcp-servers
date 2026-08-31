# whatsapp-mcp

An MCP server that exposes your own WhatsApp account to Claude Code by
driving a logged-in WhatsApp Web session (`whatsapp-web.js` + headless Chrome).

## Caveat

This is unofficial automation. It uses WhatsApp Web the way a browser does, which
is against WhatsApp's Terms of Service, and accounts doing it can be banned.
Personal account only — there is no official API for personal chat history.

## Setup

```sh
npm install          # already done
node login.js        # scan the QR: WhatsApp -> Settings -> Linked devices
```

The session persists in `.wwebjs_auth/`. You only re-run `login.js` if the link
is revoked or expires. Only one process can use that directory at a time, so
don't run `login.js` while Claude Code is actively using the WhatsApp tools.

## Tools

| Tool | Purpose |
| --- | --- |
| `list_chats` | Recent chats, newest first, with ids and unread counts |
| `search_contacts` | Find a contact by name or number, get their chat id |
| `get_messages` | Recent messages from one chat, oldest first |
| `send_message` | Send a text message to one chat |

`get_messages` and `send_message` accept a name fragment ("alice") or a full id
(`91XXXXXXXXXX@c.us`). Ambiguous names come back as a list to pick from, and
nothing is sent until the reference resolves to exactly one chat. `send_message`
also accepts a full id with no existing thread.

## Notes

- `send_message` really delivers — there is no draft or undo. Confirm recipient
  and wording before calling it.
- WhatsApp Web boots lazily on the first tool call and takes ~10-30s; later
  calls reuse the same session.
- Uses system Chrome. Override with `WHATSAPP_MCP_CHROME=/path/to/chrome`.
- Registered with Claude Code at user scope:
  `claude mcp add --scope user whatsapp -- node ~/whatsapp-mcp/server.js`

## Compatibility patch

`patch.js` works around an upstream break ([wwebjs/whatsapp-web.js#201845](https://github.com/wwebjs/whatsapp-web.js/issues/201845)).

WhatsApp Web renamed its internal id field `_serialized` -> `$1`. whatsapp-web.js
1.34.7 still reads `chat.id._serialized` in `getChatModel()` and passes it to
`createWid()`, which throws for every group chat — and since chats are mapped
through `Promise.all`, one group takes down the whole `getChats()` call. The
symptom is a bare `r: r` error; `getContacts()` keeps working, which makes it
look like an auth problem when it isn't.

`server.js` overrides `getChatModel` at runtime after `ready`, resolving ids via
`_serialized ?? $1` and skipping the group-metadata lookup we don't need. This
lives in our code rather than in `node_modules` so `npm install` can't wipe it.

**Revisit when upgrading whatsapp-web.js** — once upstream fixes this, the
override should be deleted rather than left to shadow a working implementation.

## Ad-hoc use without Claude Code

`call.js` drives the server over stdio from the shell, which is handy for
debugging or before Claude Code has loaded the MCP server:

```sh
node call.js list_chats '{"limit":10}'
node call.js get_messages '{"chat":"alice","limit":40}'
```

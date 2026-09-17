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
| `download_media` | Save an attachment from one message to disk |
| `send_message` | Send text and/or an attachment to one chat |

`get_messages` and `send_message` accept a name fragment ("alice"), a bare
phone number, or a full id in either namespace. Ambiguous names come back as a
list to pick from, and nothing is sent until the reference resolves to exactly
one chat.

WhatsApp now addresses chats by **LID** (`20XXXXXXXXXXXXX@lid`) while contacts
are still keyed by phone number (`91XXXXXXXXXX@c.us`), so the two namespaces
don't match on their own. `resolveChat` bridges them: contacts carry both
identifiers, so a number or `@c.us` id is mapped to the LID chat before lookup.

### History is only as deep as the device has synced

`get_messages` returns what WhatsApp Web has loaded, which can be far less than
you asked for — and it says so in its header when it comes up short. Pass
`deep: true` to ask the phone to sync older history first; the reply reports
whether that actually found anything.

### Sending

`send_message` takes `message`, `media_path` (attachment, with `message` as the
caption), and `reply_to` (a message id to quote — get one from `get_messages`
with `show_ids: true`). A number with no existing thread is checked against
WhatsApp with `getNumberId` before anything is sent, so a wrong number fails
loudly instead of silently.

**Replies are gated.** whatsapp-web.js drops a quote it can't use and sends the
text anyway, turning a reply into a plain message with no error. Two things must
hold: the id must resolve, and WhatsApp must consider the message replyable —
which it does *not* until the server acks it, so a message sent seconds ago
can't be quoted yet. `send_message` checks both up front and sends nothing if
either fails, rather than delivering a silently downgraded message.

Timestamps are whole seconds, so messages sent inside the same second can come
back in an order WhatsApp chose, not the order you sent them.

## Notes

- `send_message` really delivers — there is no draft or undo. Confirm recipient
  and wording before calling it.
- Attachments download to `media/` (gitignored) unless `out_dir` is given.
- Only one process may boot WhatsApp at a time. `lock.js` enforces this with a
  pidfile in `.wwebjs_auth/`, so a second `server.js` (Claude Code spawns one per
  session) or a stray `login.js` fails with a clear message instead of corrupting
  the profile. Stale locks from crashed processes are reclaimed automatically.
- Idle `server.js` processes accumulate — one per Claude Code session. They cost
  ~70 MB each and only the one that booted Chrome holds the session; reap them
  with `pkill -f whatsapp-mcp/server.js`.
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

The same `_serialized` -> `$1` rename also breaks **message** ids, which made
every `msg.id._serialized` undefined — so no message could be fetched by id, and
replies and media downloads were impossible. `patch.js` normalizes message ids
the same way, and restores `id.remote`, which the library's own
`getMessageModel` overwrites with `undefined` when it can't read the Wid.

**Revisit when upgrading whatsapp-web.js** — once upstream fixes this, the
override should be deleted rather than left to shadow a working implementation.
Checked 2026-08-31: npm latest is still 1.34.7, so the patch is still required.

## Deleting messages does not work

There is deliberately no delete tool: on the current WhatsApp Web build,
whatsapp-web.js 1.34.7 cannot delete a message at all, and fails **silently**.

`Message.delete(true)` first asks `canSenderRevokeMsg(msg)`, which returns
`false` even for your own message sent a minute ago — another casualty of the
id rename above. With that false, the library skips the revoke and falls through
to a local delete that doesn't stick. Nothing throws, so the call looks like it
succeeded. Calling `Cmd.sendRevokeMsgs` directly, bypassing the capability
check, also returns without error and changes nothing.

Verified 2026-08-31 against WhatsApp Web 2.3000.1046397296. If you add a delete
tool later, **assert the message is actually gone by re-fetching** — the return
value tells you nothing. Until then, delete on the phone.

## Ad-hoc use without Claude Code

`call.js` drives the server over stdio from the shell, which is handy for
debugging or before Claude Code has loaded the MCP server:

```sh
node call.js list_chats '{"limit":10}'
node call.js get_messages '{"chat":"alice","limit":40}'
```

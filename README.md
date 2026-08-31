# instagram-mcp

An MCP server over the **official Instagram Graph API** — no browser automation,
no ToS violation, no ban risk.

## What this can and cannot do

The Graph API is the sanctioned route, and it is genuinely narrower than the app:

| Works | Doesn't |
| --- | --- |
| Your own posts, captions, engagement | Anything on a **personal** IG account |
| Account and per-post insights | Reading arbitrary users' feeds |
| Publishing photos and Reels | Uploading a **local** file (media must be at a public https URL) |
| DMs, read and send | Starting a DM cold — Instagram allows replies only within **24h** of their last message |
| Other **Business/Creator** accounts via Business Discovery | Private or personal accounts |

**Prerequisite:** your Instagram account must be **Business or Creator** and
linked to a Facebook Page you administer. A personal account cannot use this API
at all — that is Meta's restriction, not this server's.

## Setup

```sh
npm install
node setup.js        # validates the token, finds your IG account id
```

`setup.js`'s header lists the exact steps and permission scopes for getting a
token from developers.facebook.com. Meta requires a human through that flow.

Credentials resolve in this order: `$INSTAGRAM_MCP_TOKEN`, then the macOS
Keychain under service `instagram-graph-token` — Keychain being where this
machine already keeps API tokens, and it keeps the value out of dotfiles and
shell history:

```sh
security add-generic-password -s instagram-graph-token -a "$USER" -w '<TOKEN>'
security add-generic-password -s instagram-ig-user-id  -a "$USER" -w '<IG_USER_ID>'
```

Long-lived tokens last ~60 days; when calls start failing with an OAuth error,
re-run the token exchange and replace the Keychain entry.

## Tools

| Tool | Purpose |
| --- | --- |
| `whoami` | Which account this acts as, with follower/media counts |
| `list_conversations` | Recent DM threads |
| `get_messages` | Read one DM thread, oldest first |
| `send_message` | Send a DM (24-hour reply window) |
| `list_media` | Your posts with engagement counts and permalinks |
| `get_insights` | Account insights, or per-post when `media_id` is given |
| `publish_post` | Publish an image or Reel from a public URL |
| `business_discovery` | Another public Business/Creator account and its posts |

`send_message` and `publish_post` really send and really post — a post is
public and there is no undo. Confirm wording and media with the user first.

## Notes

- Graph errors are surfaced verbatim (`error_user_msg` and `message`), because
  Meta's own wording is usually the fastest route to the missing permission.
  Missing credentials produce setup instructions, not a stack trace.
- Video publishing is asynchronous: `publish_post` polls the container's
  `status_code` for up to 60s and refuses to publish an unfinished one, rather
  than firing a publish that fails.
- Pin the API version with `INSTAGRAM_MCP_GRAPH_VERSION` (default `v21.0`).
- Register with Claude Code at user scope:
  `claude mcp add --scope user instagram -- node ~/instagram-mcp/server.js`

## Ad-hoc use without Claude Code

```sh
node call.js whoami '{}'
node call.js list_media '{"limit":5}'
```

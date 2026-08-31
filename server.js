/**
 * MCP server over the Instagram Graph API.
 *
 * Requires an Instagram Business/Creator account linked to a Facebook Page,
 * and a long-lived access token. Run `node setup.js` first.
 * stdout is reserved for JSON-RPC — everything else goes to stderr.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { get, post, getAll } from './api.js';
import { getIgUserId, getToken } from './config.js';

console.log = (...args) => console.error(...args);

const text = (s) => ({ content: [{ type: 'text', text: s }] });

/**
 * The account id, but validate the token first — a missing token is the more
 * fundamental problem and its message is the one worth showing.
 */
const igUser = () => {
  getToken();
  return getIgUserId();
};

/** Tools fail with a readable message rather than an MCP stack trace. */
const guard = (fn) => async (args) => {
  try {
    return await fn(args);
  } catch (err) {
    return text(err.message || String(err));
  }
};

const when = (iso) => (iso ? new Date(iso).toISOString().slice(0, 16).replace('T', ' ') : '');

const server = new McpServer({ name: 'instagram', version: '1.0.0' });

/* ----------------------------------------------------------------- account */

server.registerTool(
  'whoami',
  {
    title: 'Show the Instagram account in use',
    description: 'Show which Instagram Business/Creator account this server acts as, with follower and media counts.',
    inputSchema: {},
  },
  guard(async () => {
    const id = igUser();
    const me = await get(id, {
      fields: 'id,username,name,biography,followers_count,follows_count,media_count,profile_picture_url',
    });
    return text(
      [
        `@${me.username}${me.name ? ` (${me.name})` : ''} — id ${me.id}`,
        me.biography ? `Bio: ${me.biography}` : '',
        `${me.followers_count ?? '?'} followers · ${me.follows_count ?? '?'} following · ${
          me.media_count ?? '?'
        } posts`,
      ]
        .filter(Boolean)
        .join('\n')
    );
  })
);

/* --------------------------------------------------------------------- DMs */

server.registerTool(
  'list_conversations',
  {
    title: 'List Instagram DM threads',
    description:
      'List recent Instagram direct-message threads. Requires instagram_manage_messages and a ' +
      'Business/Creator account — Instagram does not expose DMs for personal accounts.',
    inputSchema: { limit: z.number().int().min(1).max(50).default(20) },
  },
  guard(async ({ limit }) => {
    const rows = await getAll(
      'me/conversations',
      { platform: 'instagram', fields: 'id,updated_time,participants' },
      limit
    );
    if (!rows.length) return text('No Instagram conversations found.');

    const lines = rows.map((c) => {
      const who = (c.participants?.data || [])
        .map((p) => p.username || p.name || p.id)
        .join(', ');
      return `${who || '(unknown)'} — ${when(c.updated_time)} — id: ${c.id}`;
    });
    return text(lines.join('\n'));
  })
);

server.registerTool(
  'get_messages',
  {
    title: 'Read an Instagram DM thread',
    description: 'Read messages in one Instagram conversation, oldest first. Get the id from list_conversations.',
    inputSchema: {
      conversation_id: z.string().min(1).describe('Conversation id from list_conversations'),
      limit: z.number().int().min(1).max(100).default(30),
    },
  },
  guard(async ({ conversation_id, limit }) => {
    const res = await get(conversation_id, {
      fields: `messages.limit(${limit}){id,created_time,from,to,message}`,
    });
    const msgs = (res.messages?.data || []).slice().reverse();
    if (!msgs.length) return text('No messages in this conversation.');

    const lines = msgs.map(
      (m) => `[${when(m.created_time)}] ${m.from?.username || m.from?.name || m.from?.id}: ${m.message || '<no text>'}`
    );
    return text(lines.join('\n'));
  })
);

server.registerTool(
  'send_message',
  {
    title: 'Send an Instagram DM',
    description:
      'Send a direct message to an Instagram user by their scoped user id (the `from.id` seen in ' +
      'get_messages). This really delivers it — confirm recipient and wording with the user first. ' +
      'Instagram only permits this within 24 hours of their last message to you.',
    inputSchema: {
      recipient_id: z.string().min(1).describe('Instagram-scoped user id of the recipient'),
      message: z.string().min(1).max(1000).describe('The message text'),
    },
  },
  guard(async ({ recipient_id, message }) => {
    await post('me/messages', {}, { recipient: { id: recipient_id }, message: { text: message } });
    return text(`Sent to ${recipient_id}.`);
  })
);

/* ------------------------------------------------------------- own content */

server.registerTool(
  'list_media',
  {
    title: 'List your Instagram posts',
    description: 'List your own posts, most recent first, with caption, type, engagement counts and permalink.',
    inputSchema: { limit: z.number().int().min(1).max(100).default(15) },
  },
  guard(async ({ limit }) => {
    const rows = await getAll(
      `${igUser()}/media`,
      {
        fields:
          'id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count',
      },
      limit
    );
    if (!rows.length) return text('No posts found.');

    const lines = rows.map((m) => {
      const caption = (m.caption || '').replace(/\s+/g, ' ').slice(0, 90);
      return (
        `[${when(m.timestamp)}] ${m.media_type}${m.like_count != null ? ` · ${m.like_count} likes` : ''}` +
        `${m.comments_count != null ? ` · ${m.comments_count} comments` : ''}\n` +
        `  ${caption || '(no caption)'}\n  ${m.permalink}\n  id: ${m.id}`
      );
    });
    return text(lines.join('\n'));
  })
);

server.registerTool(
  'get_insights',
  {
    title: 'Get Instagram insights',
    description:
      'Insights for your account, or for one post when media_id is given. Account metrics need ' +
      'instagram_manage_insights; some metrics require a minimum follower count.',
    inputSchema: {
      media_id: z.string().optional().describe('Post id from list_media; omit for account-level insights'),
      period: z.enum(['day', 'week', 'days_28']).default('day').describe('Account insights only'),
    },
  },
  guard(async ({ media_id, period }) => {
    if (media_id) {
      const res = await get(`${media_id}/insights`, {
        metric: 'impressions,reach,saved,likes,comments,shares',
      });
      const lines = (res.data || []).map(
        (m) => `${m.title || m.name}: ${m.values?.[0]?.value ?? '?'}`
      );
      return text(lines.length ? lines.join('\n') : 'No insights returned for that post.');
    }

    const res = await get(`${igUser()}/insights`, {
      metric: 'impressions,reach,profile_views',
      period,
    });
    const lines = (res.data || []).map(
      (m) => `${m.title || m.name} (${m.period}): ${m.values?.[0]?.value ?? '?'}`
    );
    return text(lines.length ? lines.join('\n') : 'No account insights returned.');
  })
);

server.registerTool(
  'publish_post',
  {
    title: 'Publish an Instagram post',
    description:
      'Publish an image or video to your Instagram account. This posts publicly — confirm the image ' +
      'and caption with the user first. The media must already be at a PUBLIC https URL; the Graph ' +
      'API cannot accept a local file. Video containers take time to process, so this polls before publishing.',
    inputSchema: {
      image_url: z.string().url().optional().describe('Public https URL of a JPEG'),
      video_url: z.string().url().optional().describe('Public https URL of an MP4 (Reels)'),
      caption: z.string().max(2200).optional().describe('Caption text'),
    },
  },
  guard(async ({ image_url, video_url, caption }) => {
    if (!image_url && !video_url) {
      return text('Nothing to publish — provide image_url or video_url (a public https URL).');
    }
    if (image_url && video_url) {
      return text('Provide only one of image_url or video_url.');
    }

    const target = igUser();
    const params = { caption };
    if (image_url) params.image_url = image_url;
    if (video_url) {
      params.video_url = video_url;
      params.media_type = 'REELS';
    }

    const container = await post(`${target}/media`, params);
    if (!container.id) return text('Instagram did not return a media container id — nothing published.');

    // Videos transcode asynchronously; publishing too early fails.
    if (video_url) {
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const st = await get(container.id, { fields: 'status_code,status' });
        if (st.status_code === 'FINISHED') break;
        if (st.status_code === 'ERROR') {
          return text(`Instagram failed to process the video: ${st.status || 'no detail'} — nothing published.`);
        }
        if (i === 19) {
          return text(
            `Video still processing after 60s (container ${container.id}) — nothing published. ` +
              `Retry publishing that container later.`
          );
        }
      }
    }

    const published = await post(`${target}/media_publish`, { creation_id: container.id });
    const permalink = published.id
      ? await get(published.id, { fields: 'permalink' }).catch(() => null)
      : null;

    return text(
      `Published. Media id ${published.id}${permalink?.permalink ? `\n${permalink.permalink}` : ''}`
    );
  })
);

/* -------------------------------------------------------- others' content */

server.registerTool(
  'business_discovery',
  {
    title: 'Read another public Instagram account',
    description:
      "Read another account's public profile and recent posts by username. Instagram only allows this " +
      'for Business/Creator accounts — personal and private accounts return an error, and this is the ' +
      'only sanctioned way to read someone else\'s content.',
    inputSchema: {
      username: z.string().min(1).describe('Their Instagram username, without the @'),
      limit: z.number().int().min(1).max(50).default(10).describe('How many of their recent posts'),
    },
  },
  guard(async ({ username, limit }) => {
    const handle = username.replace(/^@/, '').trim();
    const res = await get(igUser(), {
      fields:
        `business_discovery.username(${handle}){username,name,biography,followers_count,media_count,` +
        `media.limit(${limit}){caption,media_type,permalink,timestamp,like_count,comments_count}}`,
    });

    const bd = res.business_discovery;
    if (!bd) {
      return text(
        `No business_discovery data for @${handle}. Instagram returns this only for public ` +
          `Business/Creator accounts — personal and private accounts are not readable this way.`
      );
    }

    const header = [
      `@${bd.username}${bd.name ? ` (${bd.name})` : ''}`,
      bd.biography || '',
      `${bd.followers_count ?? '?'} followers · ${bd.media_count ?? '?'} posts`,
    ]
      .filter(Boolean)
      .join('\n');

    const posts = (bd.media?.data || []).map(
      (m) =>
        `[${when(m.timestamp)}] ${m.media_type} · ${m.like_count ?? '?'} likes · ${
          m.comments_count ?? '?'
        } comments\n  ${(m.caption || '(no caption)').replace(/\s+/g, ' ').slice(0, 90)}\n  ${m.permalink}`
    );

    return text(`${header}\n\n${posts.join('\n') || 'No public posts returned.'}`);
  })
);

await server.connect(new StdioServerTransport());
console.error('[instagram-mcp] server connected');

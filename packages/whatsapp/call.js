/** Ad-hoc CLI for the WhatsApp MCP server. */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli } from '@mcp/shared/call.js';

const HERE = dirname(fileURLToPath(import.meta.url));

await runCli({
  serverPath: join(HERE, 'server.js'),
  name: 'whatsapp-call-cli',
  examples: [
    "node call.js list_chats '{\"limit\":10}'",
    "node call.js get_messages '{\"chat\":\"<name or id>\",\"limit\":30}'",
  ],
});

/** Ad-hoc CLI for the Instagram MCP server. */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli } from '@mcp/shared/call.js';

const HERE = dirname(fileURLToPath(import.meta.url));

await runCli({
  serverPath: join(HERE, 'server.js'),
  name: 'instagram-call-cli',
  examples: ["node call.js whoami '{}'", "node call.js list_media '{\"limit\":5}'"],
});

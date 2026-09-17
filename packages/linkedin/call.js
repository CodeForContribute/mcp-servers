/** Ad-hoc CLI for the LinkedIn MCP server. */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCli } from '@mcp/shared/call.js';

const HERE = dirname(fileURLToPath(import.meta.url));

await runCli({
  serverPath: join(HERE, 'server.js'),
  name: 'linkedin-call-cli',
  examples: [
    "node call.js list_conversations '{\"limit\":10}'",
    "node call.js search_jobs '{\"keywords\":\"backend engineer\",\"location\":\"Bengaluru\"}'",
  ],
});

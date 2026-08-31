/**
 * Ad-hoc CLI for the MCP server, useful before Claude Code has loaded it.
 *   node call.js list_conversations '{"limit":10}'
 *   node call.js search_jobs '{"keywords":"backend engineer","location":"Bengaluru"}'
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const [, , toolName, rawArgs = '{}'] = process.argv;

if (!toolName) {
  console.error('usage: node call.js <tool> [json-args]');
  process.exit(1);
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(HERE, 'server.js')],
  stderr: 'inherit',
});

const client = new Client({ name: 'linkedin-call-cli', version: '1.0.0' });
await client.connect(transport);

try {
  const res = await client.callTool(
    { name: toolName, arguments: JSON.parse(rawArgs) },
    undefined,
    { timeout: 180_000 }
  );
  for (const block of res.content ?? []) {
    if (block.type === 'text') console.log(block.text);
  }
  if (res.isError) process.exitCode = 1;
} catch (err) {
  console.error('CALL FAILED:', err?.message ?? err);
  process.exitCode = 1;
} finally {
  await client.close();
}

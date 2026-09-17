/**
 * Ad-hoc CLI for an MCP server, useful before Claude Code has loaded it.
 *
 * Each server keeps its own `call.js` so the usage line can name tools that
 * actually exist there; this holds the part that never differed.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

/**
 * Run one tool against `serverPath` and print its text blocks.
 *
 * @param {object}   opts
 * @param {string}   opts.serverPath  absolute path to the server's server.js
 * @param {string}   opts.name        client name, e.g. 'whatsapp-call-cli'
 * @param {string[]} [opts.examples]  usage lines shown when no tool is given
 */
export async function runCli({ serverPath, name, examples = [] }) {
  const [, , toolName, rawArgs = '{}'] = process.argv;

  if (!toolName) {
    console.error('usage: node call.js <tool> [json-args]');
    for (const line of examples) console.error(`  ${line}`);
    process.exit(1);
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    stderr: 'inherit',
  });

  const client = new Client({ name, version: '1.0.0' });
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
}

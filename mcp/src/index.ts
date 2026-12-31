#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { SplitProClient } from './client.ts';
import { readConfig } from './config.ts';
import { createSplitProServer } from './server.ts';

const main = async () => {
  const server = createSplitProServer(new SplitProClient(readConfig(process.env)));
  await server.connect(new StdioServerTransport());
};

main().catch((error: unknown) => {
  console.error(`splitpro-mcp: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});

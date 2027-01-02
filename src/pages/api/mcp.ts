import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import type { NextApiRequest, NextApiResponse } from 'next';

import { createApiContext } from '~/server/api/apiContext';
import { parseApiKeyFromHeaders } from '~/server/api/apiKey';
import { apiRouter } from '~/server/api/apiRouter';

import { SplitProClient } from '../../../mcp/src/client.ts';
import { createSplitProServer } from '../../../mcp/src/server.ts';

/** Only used to build request URLs. Nothing is sent over the network. */
const IN_PROCESS_ORIGIN = 'http://splitpro.internal';

const jsonRpcError = (code: number, message: string) => ({
  jsonrpc: '2.0',
  error: { code, message },
  id: null,
});

/**
 * Remote MCP endpoint (`/api/mcp`) for clients that cannot run the local server
 * in `mcp/`, such as custom connectors in Claude. It serves the same tools over
 * stateless Streamable HTTP, so it also works on serverless hosts.
 *
 * Every request authenticates with the caller's own API key, never the cookie
 * session. The tools call the public API router (`/api/v1`) in-process, so they
 * can only do what that key can do there.
 */
const mcpHandler = async (req: NextApiRequest, res: NextApiResponse) => {
  // Stateless: there is no session to delete and no server-initiated stream to GET.
  if ('POST' !== req.method) {
    res.setHeader('Allow', 'POST');
    res.status(405).json(jsonRpcError(-32000, 'Method not allowed.'));
    return;
  }

  const apiKey = parseApiKeyFromHeaders(req.headers);
  const context = await createApiContext({ req });
  if (!apiKey || !context.session) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="SplitPro"');
    res
      .status(401)
      .json(
        jsonRpcError(
          -32001,
          'Missing, unknown or expired API key. Create one in SplitPro under Account → API keys.',
        ),
      );
    return;
  }

  const client = new SplitProClient({
    baseUrl: IN_PROCESS_ORIGIN,
    apiKey,
    fetch: (input, init) =>
      fetchRequestHandler({
        endpoint: '/api/v1',
        req: new Request(input, init),
        router: apiRouter,
        createContext: () => context,
      }),
  });
  const server = createSplitProServer(client);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  // Also aborts a running tool when the caller disconnects: no expense is added if it was not sent yet.
  res.on('close', () => {
    server.close().catch(console.error);
  });

  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
};

export default mcpHandler;

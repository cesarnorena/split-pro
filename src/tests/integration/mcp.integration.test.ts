import { type AddressInfo } from 'node:net';
import { createServer } from 'node:http';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { type NextApiRequest, type NextApiResponse } from 'next';

import mcpHandler from '~/pages/api/mcp';
import { generateApiKey } from '~/server/api/apiKey';

import { db } from './database';
import { testGroup, testScenario } from './factories';

/** Runs the route on a real HTTP server, with the two Next.js helpers it uses. */
const createTestServer = () =>
  createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(chunk as Buffer);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    const apiReq = Object.assign(req, { body: text ? JSON.parse(text) : undefined });
    const apiRes = Object.assign(res, {
      status: (code: number) => {
        res.statusCode = code;
        return apiRes;
      },
      json: (data: unknown) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(data));
      },
    });
    await mcpHandler(apiReq as unknown as NextApiRequest, apiRes as unknown as NextApiResponse);
  });

const createKey = async (userId: number, expiresAt: Date | null = null) => {
  const { key, hashedKey, partialKey } = generateApiKey();
  await db.apiKey.create({ data: { userId, name: 'MCP', hashedKey, partialKey, expiresAt } });
  return key;
};

describe('remote MCP endpoint', () => {
  const server = createTestServer();
  const endpoint = () =>
    new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mcp`);

  beforeAll(
    () =>
      new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', resolve);
      }),
  );
  afterAll(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );

  const connect = async (key: string) => {
    const client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(endpoint(), {
        requestInit: { headers: { Authorization: `Bearer ${key}` } },
      }),
    );
    return client;
  };
  const callTool = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const [content] = result.content as { text: string }[];
    return { isError: Boolean(result.isError), text: content!.text };
  };
  const post = (headers: Record<string, string> = {}) =>
    fetch(endpoint(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });

  it('rejects missing, unknown and expired keys, and ignores cookies', async () => {
    const { owner } = await testScenario();
    const expired = await createKey(owner.id, new Date(Date.now() - 1000));
    const responses = await Promise.all([
      post(),
      post({ Cookie: 'next-auth.session-token=anything' }),
      post({ Authorization: 'Bearer spro_unknown' }),
      post({ Authorization: `Bearer ${expired}` }),
    ]);
    responses.forEach((response) => {
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toContain('Bearer');
    });
  });

  it('only accepts POST', async () => {
    const response = await fetch(endpoint());
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });

  it('lists the tools and marks only add_expense as writing', async () => {
    const { owner } = await testScenario();
    const client = await connect(await createKey(owner.id));
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(9);
    expect(
      tools.filter(({ annotations }) => !annotations?.readOnlyHint).map(({ name }) => name),
    ).toEqual(['splitpro_add_expense']);
  });

  it('acts only as the owner of each key, also for concurrent callers', async () => {
    const { owner, outsider, group } = await testScenario();
    const otherGroup = await testGroup(outsider.id);
    const [ownerClient, outsiderClient] = await Promise.all([
      connect(await createKey(owner.id)),
      connect(await createKey(outsider.id)),
    ]);
    const [ownerMe, outsiderMe, allowed, denied] = await Promise.all([
      callTool(ownerClient, 'splitpro_get_me'),
      callTool(outsiderClient, 'splitpro_get_me'),
      callTool(ownerClient, 'splitpro_get_group', { groupId: group.id }),
      callTool(ownerClient, 'splitpro_get_group', { groupId: otherGroup.id }),
    ]);
    expect(JSON.parse(ownerMe.text)).toMatchObject({ id: owner.id });
    expect(JSON.parse(outsiderMe.text)).toMatchObject({ id: outsider.id });
    expect(allowed.isError).toBe(false);
    expect(allowed.text).not.toContain(group.publicId);
    expect(denied).toMatchObject({ isError: true, text: expect.stringContaining('403') });
  });

  it('previews without saving, then adds a balanced expense', async () => {
    const { owner, member, group } = await testScenario();
    const client = await connect(await createKey(owner.id));
    const input = {
      name: 'Mercado',
      amount: '87.31',
      currency: 'BRL',
      paidBy: owner.id,
      groupId: group.id,
      split: { type: 'equal', userIds: [owner.id, member.id] },
      expenseDate: '2026-12-30',
    };
    expect((await callTool(client, 'splitpro_preview_expense', input)).isError).toBe(false);
    expect(await db.expense.count()).toBe(0);

    expect((await callTool(client, 'splitpro_add_expense', input)).isError).toBe(false);
    const [expense, ...others] = await db.expense.findMany({
      include: { expenseParticipants: { orderBy: { userId: 'asc' } } },
    });
    expect(others).toHaveLength(0);
    expect(expense).toMatchObject({ name: 'Mercado', amount: 8731n, addedBy: owner.id });
    expect(expense!.expenseParticipants.map(({ amount }) => amount)).toEqual([4365n, -4365n]);
  });

  it('saves nothing when the API rejects the expense', async () => {
    const { owner, outsider, group } = await testScenario();
    const client = await connect(await createKey(owner.id));
    const result = await callTool(client, 'splitpro_add_expense', {
      name: 'Not allowed',
      amount: '10.00',
      currency: 'BRL',
      paidBy: owner.id,
      groupId: group.id,
      split: { type: 'equal', userIds: [owner.id, outsider.id] },
    });
    expect(result.isError).toBe(true);
    expect(result.text).not.toContain('outcome is unknown');
    expect(await db.expense.count()).toBe(0);
  });
});

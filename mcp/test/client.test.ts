import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SplitProApiError, SplitProClient } from '../src/client.ts';

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('SplitProClient', () => {
  it('builds /api/v1 URLs, drops undefined input and trims the base URL', async () => {
    const seen: string[] = [];
    const client = new SplitProClient({
      baseUrl: 'https://split.example.com/',
      apiKey: 'spro_k',
      fetch: async (url) => {
        seen.push(String(url));
        return jsonResponse(200, { result: { data: 1 } });
      },
    });

    await client.query('group.getGroupDetails', { groupId: 3, search: undefined });
    await client.query('user.me');

    assert.deepEqual(seen, [
      'https://split.example.com/api/v1/group.getGroupDetails?input=%7B%22groupId%22%3A3%7D',
      'https://split.example.com/api/v1/user.me',
    ]);
  });

  it('turns tRPC errors into SplitProApiError', async () => {
    const client = new SplitProClient({
      baseUrl: 'https://split.example.com',
      apiKey: 'spro_k',
      fetch: async () =>
        jsonResponse(400, {
          error: {
            message: 'Participant balances must sum to zero',
            data: { code: 'BAD_REQUEST' },
          },
        }),
    });

    await assert.rejects(client.mutate('expense.addOrEditExpense', []), (error: unknown) => {
      assert.ok(error instanceof SplitProApiError);
      assert.equal(error.status, 400);
      assert.equal(error.code, 'BAD_REQUEST');
      assert.equal(error.message, 'Participant balances must sum to zero');
      return true;
    });
  });

  it('explains responses that are not from SplitPro', async () => {
    const client = new SplitProClient({
      baseUrl: 'https://split.example.com',
      apiKey: 'spro_k',
      fetch: async () => new Response('<html>Login</html>', { status: 200 }),
    });
    await assert.rejects(
      client.query('user.me'),
      /Is SPLITPRO_URL the address of a SplitPro server/,
    );
  });

  it('says which server it could not reach, without the key', async () => {
    const client = new SplitProClient({
      baseUrl: 'https://split.example.com',
      apiKey: 'spro_secret',
      fetch: async () => {
        throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND') });
      },
    });
    await assert.rejects(client.query('user.me'), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        'Could not reach SplitPro at https://split.example.com (getaddrinfo ENOTFOUND).',
      );
      assert.doesNotMatch(error.message, /spro_secret/);
      return true;
    });
  });

  it('does not follow redirects, so the request body never goes to another host', async () => {
    const seen: RequestInit[] = [];
    const client = new SplitProClient({
      baseUrl: 'https://split.example.com',
      apiKey: 'spro_k',
      fetch: async (_url, init) => {
        seen.push(init ?? {});
        return new Response(null, {
          status: 308,
          headers: { Location: 'https://other.example.net/api/v1/expense.addOrEditExpense' },
        });
      },
    });
    await assert.rejects(client.mutate('expense.addOrEditExpense', []), (error: unknown) => {
      assert.ok(error instanceof SplitProApiError);
      assert.equal(error.status, 308);
      assert.match(error.message, /redirect to https:\/\/other\.example\.net/);
      assert.match(error.message, /SPLITPRO_URL/);
      return true;
    });
    assert.equal(seen[0]?.redirect, 'manual');
  });

  it('redacts the key when an error message or code echoes it', async () => {
    const apiKey = 'spro_dummy_secret';
    const echoing = new SplitProClient({
      baseUrl: 'https://split.example.com',
      apiKey,
      fetch: async () =>
        jsonResponse(401, {
          error: { message: `Bad token Bearer ${apiKey}`, data: { code: `X_${apiKey}` } },
        }),
    });
    await assert.rejects(echoing.query('user.me'), (error: unknown) => {
      assert.ok(error instanceof SplitProApiError);
      assert.equal(error.message, 'Bad token Bearer [redacted]');
      assert.equal(error.code, 'X_[redacted]');
      return true;
    });

    const failing = new SplitProClient({
      baseUrl: 'https://split.example.com',
      apiKey,
      fetch: async () => {
        throw new TypeError('fetch failed', { cause: new Error(`proxy said ${apiKey}`) });
      },
    });
    await assert.rejects(failing.query('user.me'), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, new RegExp(apiKey));
      assert.match(error.message, /proxy said \[redacted\]/);
      return true;
    });
  });

  it('redacts the key from successful responses too', async () => {
    const apiKey = 'spro_dummy_secret';
    const client = new SplitProClient({
      baseUrl: 'https://split.example.com',
      apiKey,
      fetch: async () => jsonResponse(200, { result: { data: { nested: [`key ${apiKey}`] } } }),
    });
    assert.deepEqual(await client.query('user.me'), { nested: ['key [redacted]'] });
  });

  it('sends the time zone header like the web app', async () => {
    const seen: Headers[] = [];
    const client = new SplitProClient({
      baseUrl: 'https://split.example.com',
      apiKey: 'spro_k',
      timeZone: 'America/Sao_Paulo',
      fetch: async (_url, init) => {
        seen.push(new Headers(init?.headers));
        return jsonResponse(200, { result: { data: 1 } });
      },
    });
    await client.query('expense.getAllExpenses');
    assert.equal(seen[0]?.get('x-time-zone'), 'America/Sao_Paulo');
  });
});

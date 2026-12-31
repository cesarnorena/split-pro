import { env } from '~/env';
import { deleteUploads, readUpload, saveUpload } from '~/server/uploadStorage';

jest.mock('~/env', () => ({
  env: {
    SUPABASE_URL: 'https://project.supabase.co/',
    SUPABASE_SECRET_KEY: 'sb_secret_test',
    SUPABASE_STORAGE_BUCKET: 'splitpro-uploads',
  },
}));

const objectUrl = 'https://project.supabase.co/storage/v1/object/splitpro-uploads';
const credentials = { apikey: 'sb_secret_test', Authorization: 'Bearer sb_secret_test' };

/** Minimal stand-in: jsdom provides neither `fetch` nor `Response`. */
const reply = (status: number, body = '') => {
  const response = {
    ok: 200 <= status && 300 > status,
    status,
    text: () => Promise.resolve(body),
    json: () => Promise.resolve().then((): unknown => JSON.parse(body)),
    arrayBuffer: () => Promise.resolve(new Uint8Array(Buffer.from(body)).buffer),
    clone: () => response,
  };
  return response;
};

describe('Supabase upload storage', () => {
  const originalFetch = globalThis.fetch;
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    globalThis.fetch = fetchMock;
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
  });

  it('uploads WebP bytes to the bucket', async () => {
    fetchMock.mockResolvedValue(reply(200));
    await saveUpload('1/receipt.webp', Buffer.from('image'));
    expect(fetchMock).toHaveBeenCalledWith(
      `${objectUrl}/1/receipt.webp`,
      expect.objectContaining({
        method: 'POST',
        headers: { ...credentials, 'Content-Type': 'image/webp' },
      }),
    );
  });

  it('reads an object', async () => {
    fetchMock.mockResolvedValue(reply(200, 'image'));
    await expect(readUpload(['1', 'receipt.webp'])).resolves.toEqual({
      status: 'ok',
      body: Buffer.from('image'),
    });
  });

  it.each([
    [404, ''],
    [400, '{"statusCode":"404","error":"not_found"}'],
  ])('reports a missing object as not found (HTTP %s)', async (status, body) => {
    fetchMock.mockResolvedValue(reply(status, body));
    await expect(readUpload(['1', 'missing.webp'])).resolves.toEqual({ status: 'not-found' });
  });

  it.each([[['..', 'other', 'x.webp']], [['.']], [['1', '../../other/x.webp']], [['1', '']]])(
    'rejects unsafe paths without a request (%j)',
    async (parts) => {
      await expect(readUpload(parts)).resolves.toEqual({ status: 'forbidden' });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('deletes objects by key', async () => {
    fetchMock.mockResolvedValue(reply(200));
    await deleteUploads(['1/a.webp', '1/a-thumb.webp']);
    expect(fetchMock).toHaveBeenCalledWith(
      objectUrl,
      expect.objectContaining({
        method: 'DELETE',
        body: '{"prefixes":["1/a.webp","1/a-thumb.webp"]}',
      }),
    );
  });

  it('surfaces storage failures', async () => {
    fetchMock.mockResolvedValue(reply(403, 'denied'));
    await expect(saveUpload('1/a.webp', Buffer.from('x'))).rejects.toThrow('denied');
    await expect(readUpload(['1', 'a.webp'])).rejects.toThrow('denied');
    await expect(deleteUploads(['1/a.webp'])).rejects.toThrow('denied');
  });

  it('refuses a partial configuration instead of falling back to local disk', async () => {
    jest.replaceProperty(env, 'SUPABASE_SECRET_KEY', undefined);
    await expect(saveUpload('1/a.webp', Buffer.from('x'))).rejects.toThrow('SUPABASE_SECRET_KEY');
    jest.restoreAllMocks();
  });
});

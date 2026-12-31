import fs from 'node:fs/promises';
import path from 'node:path';

import { env } from '~/env';
import { getUploadDir, resolveUploadPath } from '~/server/uploads';

// Turbopack only reads the lowercase `turbopackIgnore` directive; see uploads.ts.
/* oxlint-disable capitalized-comments */

export type ReadUploadResult =
  | { status: 'ok'; body: Buffer }
  | { status: 'forbidden' }
  | { status: 'not-found' };

/** Uploads live in Supabase Storage when it is configured, otherwise in the local directory. */
const getSupabaseConfig = () => {
  const { SUPABASE_URL: url, SUPABASE_SECRET_KEY: key, SUPABASE_STORAGE_BUCKET: bucket } = env;
  if (!url && !key) {
    return null;
  }
  if (!url || !key) {
    throw new Error('Supabase Storage needs both SUPABASE_URL and SUPABASE_SECRET_KEY');
  }
  return {
    objectUrl: `${url.replace(/\/+$/, '')}/storage/v1/object/${encodeURIComponent(bucket)}`,
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  };
};

const encodeKey = (parts: string[]) => parts.map(encodeURIComponent).join('/');

/** `fetch` normalises dot segments, so they could otherwise reach outside the bucket. */
const isSafeSegment = (part: string) =>
  '' !== part && '.' !== part && '..' !== part && !/[/\\]/.test(part);

const storageError = async (action: string, response: Response) =>
  new Error(`Supabase Storage ${action} failed (${response.status}): ${await response.text()}`);

/** Older Storage versions answer 400 for a missing object and put the 404 in the body. */
const isNotFound = async (response: Response) => {
  if (404 === response.status) {
    return true;
  }
  if (400 !== response.status) {
    return false;
  }
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  return (
    'object' === typeof body &&
    null !== body &&
    'statusCode' in body &&
    '404' === String(body.statusCode)
  );
};

export const saveUpload = async (key: string, body: Buffer): Promise<void> => {
  const supabase = getSupabaseConfig();
  if (!supabase) {
    const filePath = path.join(/* turbopackIgnore: true */ getUploadDir(), key);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, body);
    return;
  }

  const response = await fetch(`${supabase.objectUrl}/${encodeKey(key.split('/'))}`, {
    method: 'POST',
    headers: { ...supabase.headers, 'Content-Type': 'image/webp' },
    body: new Uint8Array(body),
  });
  if (!response.ok) {
    throw await storageError('upload', response);
  }
};

export const readUpload = async (parts: string[]): Promise<ReadUploadResult> => {
  const supabase = getSupabaseConfig();
  if (!supabase) {
    const resolved = await resolveUploadPath(parts);
    if ('ok' !== resolved.status) {
      return resolved;
    }
    return { status: 'ok', body: await fs.readFile(/* turbopackIgnore: true */ resolved.path) };
  }

  if (!parts.every(isSafeSegment)) {
    return { status: 'forbidden' };
  }
  const response = await fetch(`${supabase.objectUrl}/${encodeKey(parts)}`, {
    headers: supabase.headers,
  });
  if (response.ok) {
    return { status: 'ok', body: Buffer.from(await response.arrayBuffer()) };
  }
  if (await isNotFound(response)) {
    return { status: 'not-found' };
  }
  throw await storageError('download', response);
};

/** Deletes uploads by key. Keys that no longer exist are ignored. */
export const deleteUploads = async (keys: string[]): Promise<void> => {
  const supabase = getSupabaseConfig();
  if (!supabase) {
    await Promise.all(
      keys.map((key) =>
        fs.rm(path.join(/* turbopackIgnore: true */ getUploadDir(), key), { force: true }),
      ),
    );
    return;
  }

  const response = await fetch(supabase.objectUrl, {
    method: 'DELETE',
    headers: { ...supabase.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: keys }),
  });
  if (!response.ok) {
    throw await storageError('delete', response);
  }
};

/* oxlint-enable capitalized-comments */

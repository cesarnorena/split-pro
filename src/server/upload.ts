import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import type { NextApiRequest, NextApiResponse } from 'next';
import sharp from 'sharp';

import { env } from '~/env';

import { type File, formidable } from 'formidable';
import { saveUpload } from '~/server/uploadStorage';

/**
 * Store a multipart `file` upload as WebP (plus thumbnail) for the given user
 * and respond with its file key. Serves `/api/v1/upload` (API key or cookie
 * session), which must disable Next's body parser and authenticate the
 * request beforehand.
 */
export const handleUpload = async (req: NextApiRequest, res: NextApiResponse, userId: number) => {
  const form = formidable({
    keepExtensions: true,
    maxFileSize: env.UPLOAD_MAX_FILE_SIZE_MB * 1024 * 1024,
  });

  let uploadedFile: File | undefined = undefined;

  try {
    const [, files] = await form.parse(req);
    uploadedFile = files.file?.[0];

    if (!uploadedFile) {
      return res.status(400).json({ error: 'No file provided' });
    }

    const baseKey = `${userId}/${randomUUID()}`;
    const key = `${baseKey}.webp`;

    const fileBuffer = await fs.readFile(uploadedFile.filepath);

    const image = await sharp(fileBuffer)
      .resize({ width: 1200, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    await saveUpload(key, image);

    const thumbnail = await sharp(fileBuffer).resize(200).webp({ quality: 60 }).toBuffer();
    await saveUpload(`${baseKey}-thumb.webp`, thumbnail);

    return res.status(200).json({ key });
  } catch (error) {
    console.error('Upload error:', error);
    return res.status(500).json({ error: 'Internal Server Error' });
  } finally {
    try {
      if (uploadedFile) {
        await fs.unlink(uploadedFile.filepath);
      }
    } catch {
      // Ignore errors
    }
  }
};

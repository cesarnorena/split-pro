import type { NextApiRequest, NextApiResponse } from 'next';
import { getServerSession } from 'next-auth/next';

import { authOptions } from '~/server/auth';
import { readUpload } from '~/server/uploadStorage';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if ('GET' !== req.method) {
    return res.status(405).end();
  }

  const session = await getServerSession(req, res, authOptions);
  if (!session) {
    return res.status(403).send('Unauthorized');
  }

  const { path: pathParts } = req.query;

  if (!pathParts || !Array.isArray(pathParts)) {
    return res.status(400).send('Invalid path');
  }

  const upload = await readUpload(pathParts);
  if ('forbidden' === upload.status) {
    return res.status(403).send('Forbidden');
  }
  if ('not-found' === upload.status) {
    return res.status(404).send('File not found');
  }

  res.setHeader('Content-Type', 'image/webp');
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');

  return res.send(upload.body);
}

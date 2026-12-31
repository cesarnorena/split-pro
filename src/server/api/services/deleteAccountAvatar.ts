import { type PrismaClient } from '@prisma/client';

import { deleteUploads } from '~/server/uploadStorage';

/** Remove only an uploaded avatar belonging to this user, never shared receipts. */
export const deleteAccountAvatar = async (
  db: PrismaClient,
  userId: number,
  image: string | null,
) => {
  if (!image || !new RegExp(`^${userId}/[0-9a-f-]{36}\\.webp$`, 'i').test(image)) {
    return;
  }
  const references = await Promise.all([
    db.user.count({ where: { image } }),
    db.group.count({ where: { image } }),
    db.expense.count({ where: { fileKey: image } }),
  ]);
  if (references.some((count) => 0 < count)) {
    return;
  }
  await deleteUploads([image, image.replace('.webp', '-thumb.webp')]);
};

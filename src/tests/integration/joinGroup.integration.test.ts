import { SplitType } from '@prisma/client';

import { joinGroup } from '~/server/api/services/splitService';

import { db } from './database';
import { testScenario } from './factories';
import { callerFor } from './trpc';

type Join = (userId: number, publicId: string) => Promise<{ id: number }>;

// The shared link (`/join-group`) uses the service; API clients use the procedure.
const entryPoints: [string, Join][] = [
  ['shared link service', joinGroup],
  ['tRPC procedure', (userId, groupId) => callerFor(userId).group.joinGroup({ groupId })],
];

const memberIds = async (groupId: number) =>
  (await db.groupUser.findMany({ where: { groupId }, orderBy: { userId: 'asc' } })).map(
    ({ userId }) => userId,
  );

const saveDefaultSplit = (groupId: number, userIds: number[]) =>
  db.groupDefaultSplit.create({
    data: {
      groupId,
      splitType: SplitType.EQUAL,
      shares: Object.fromEntries(userIds.map((userId) => [userId, '1'])),
    },
  });

describe.each(entryPoints)('joining a group through the %s', (_name, join) => {
  it('adds a new member and returns the group', async () => {
    const { owner, member, outsider, group } = await testScenario();

    expect(await join(outsider.id, group.publicId)).toMatchObject({ id: group.id });

    expect(await memberIds(group.id)).toEqual([owner.id, member.id, outsider.id]);
  });

  it('returns the group when the user is already a member', async () => {
    const { owner, member, group } = await testScenario();

    expect(await join(member.id, group.publicId)).toMatchObject({ id: group.id });

    expect(await memberIds(group.id)).toEqual([owner.id, member.id]);
  });

  it('succeeds for every request when the link is opened several times at once', async () => {
    const { owner, member, outsider, group } = await testScenario();

    const results = await Promise.all(
      Array.from({ length: 4 }, () => join(outsider.id, group.publicId)),
    );

    expect(results.map(({ id }) => id)).toEqual(Array(4).fill(group.id));
    expect(await memberIds(group.id)).toEqual([owner.id, member.id, outsider.id]);
  });

  it('clears the default split, which does not include the new member', async () => {
    const { owner, member, outsider, group } = await testScenario();
    await saveDefaultSplit(group.id, [owner.id, member.id]);

    await join(outsider.id, group.publicId);

    expect(await db.groupDefaultSplit.findUnique({ where: { groupId: group.id } })).toBeNull();
  });

  it('keeps the default split when an existing member opens the link again', async () => {
    const { owner, member, group } = await testScenario();
    await saveDefaultSplit(group.id, [owner.id, member.id]);

    await join(member.id, group.publicId);

    expect(await db.groupDefaultSplit.findUnique({ where: { groupId: group.id } })).not.toBeNull();
  });

  it('rejects an unknown group as NOT_FOUND', async () => {
    const { outsider } = await testScenario();

    await expect(join(outsider.id, 'unknown')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await db.groupUser.count({ where: { userId: outsider.id } })).toBe(0);
  });
});

it('does not let a signed-out caller join', async () => {
  const { group } = await testScenario();

  await expect(callerFor(null).group.joinGroup({ groupId: group.publicId })).rejects.toMatchObject({
    code: 'UNAUTHORIZED',
  });
});

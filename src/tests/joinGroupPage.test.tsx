/** @jest-environment jsdom */

import { screen } from '@testing-library/react';
import { TRPCError } from '@trpc/server';
import { type GetServerSidePropsContext } from 'next';
import { type User } from 'next-auth';

import JoinGroupPage, { getServerSideProps } from '~/pages/join-group';
import { joinGroup } from '~/server/api/services/splitService';
import { getServerAuthSession } from '~/server/auth';
import { renderWithProviders } from '~/tests/helpers/render';
import { createTestSession } from '~/tests/helpers/session';

jest.mock('~/server/auth', () => ({ getServerAuthSession: jest.fn() }));
jest.mock('~/server/api/services/splitService', () => ({ joinGroup: jest.fn() }));
jest.mock('~/utils/i18n/server', () => ({
  customServerSideTranslations: jest.fn().mockResolvedValue({}),
}));

const mockSession = jest.mocked(getServerAuthSession);
const mockJoinGroup = jest.mocked(joinGroup);

const open = async (groupId?: string | string[]) => {
  const res = { statusCode: 200 };
  const result = await getServerSideProps({
    query: { groupId },
    resolvedUrl: `/join-group?groupId=${String(groupId)}`,
    locale: 'en',
    res,
  } as unknown as GetServerSidePropsContext);
  return { result, res };
};

describe('/join-group', () => {
  const session = createTestSession();

  beforeEach(() => {
    jest.resetAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockSession.mockResolvedValue(session);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('getServerSideProps', () => {
    it('sends signed-out visitors to sign in and keeps the invite link', async () => {
      mockSession.mockResolvedValue(null);

      expect((await open('abc')).result).toEqual({
        redirect: {
          destination: '/auth/signin?callbackUrl=%2Fjoin-group%3FgroupId%3Dabc',
          permanent: false,
        },
      });
      expect(mockJoinGroup).not.toHaveBeenCalled();
    });

    it('joins and opens the group', async () => {
      mockJoinGroup.mockResolvedValue({ id: 7 } as Awaited<ReturnType<typeof joinGroup>>);

      expect((await open('abc')).result).toEqual({
        redirect: { destination: '/groups/7', permanent: false },
      });
      expect(mockJoinGroup).toHaveBeenCalledWith(session.user.id, 'abc');
    });

    it.each([
      ['missing', undefined],
      ['empty', ''],
      ['repeated', ['a', 'b']],
    ])('reports an invalid link when the group ID is %s', async (_case, groupId) => {
      const { result, res } = await open(groupId);

      expect(result).toMatchObject({ props: { error: 'invalid_link' } });
      expect(res.statusCode).toBe(404);
      expect(mockJoinGroup).not.toHaveBeenCalled();
    });

    it('reports an invalid link when the group does not exist', async () => {
      mockJoinGroup.mockRejectedValue(new TRPCError({ code: 'NOT_FOUND' }));

      const { result, res } = await open('unknown');

      expect(result).toMatchObject({ props: { error: 'invalid_link' } });
      expect(res.statusCode).toBe(404);
    });

    it('reports an unexpected failure without blaming the link', async () => {
      mockJoinGroup.mockRejectedValue(new Error('connection lost'));

      const { result, res } = await open('abc');

      expect(result).toMatchObject({ props: { error: 'join_failed' } });
      expect(res.statusCode).toBe(500);
      expect(console.error).toHaveBeenCalled();
    });
  });

  describe('error page', () => {
    it.each([
      ['invalid_link', /invite link is not valid/i],
      ['join_failed', /could not add you to the group/i],
    ] as const)('explains %s and links to the groups', (error, message) => {
      renderWithProviders(<JoinGroupPage user={session.user as User} error={error} />);

      expect(screen.getByText(message)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Go to groups' })).toHaveAttribute('href', '/groups');
    });
  });
});

import { TRPCError } from '@trpc/server';
import { type GetServerSideProps } from 'next';
import { useTranslation } from 'next-i18next';
import Head from 'next/head';
import Link from 'next/link';

import MainLayout from '~/components/Layout/MainLayout';
import { Button } from '~/components/ui/button';
import { joinGroup } from '~/server/api/services/splitService';
import { getServerAuthSession } from '~/server/auth';
import type { NextPageWithUser } from '~/types';
import { customServerSideTranslations } from '~/utils/i18n/server';

interface JoinGroupProps {
  error: 'invalid_link' | 'join_failed';
}

/** Only rendered when joining fails; a successful join redirects to the group. */
const JoinGroupPage: NextPageWithUser<JoinGroupProps> = ({ error }) => {
  const { t } = useTranslation();

  return (
    <>
      <Head>
        <title>{t('navigation.groups')}</title>
      </Head>
      <MainLayout title={t('navigation.groups')}>
        <div className="mt-[30vh] flex flex-col items-center justify-center gap-6 px-4 text-center">
          <p className="text-muted-foreground">
            {'invalid_link' === error
              ? t('errors.invite_link_invalid')
              : t('errors.join_group_failed')}
          </p>
          <Button asChild>
            <Link href="/groups">{t('invite_message.go_to_groups')}</Link>
          </Button>
        </div>
      </MainLayout>
    </>
  );
};

JoinGroupPage.auth = true;

export default JoinGroupPage;

export const getServerSideProps: GetServerSideProps<JoinGroupProps> = async (context) => {
  const session = await getServerAuthSession(context);

  if (!session) {
    return {
      redirect: {
        destination: `/auth/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`,
        permanent: false,
      },
    };
  }

  const showError = async (error: JoinGroupProps['error'], statusCode: number) => {
    context.res.statusCode = statusCode;
    return {
      props: { ...(await customServerSideTranslations(context.locale, ['common'])), error },
    };
  };

  const { groupId } = context.query;
  if (!groupId || Array.isArray(groupId)) {
    return showError('invalid_link', 404);
  }

  try {
    const { id } = await joinGroup(session.user.id, groupId);
    return { redirect: { destination: `/groups/${id}`, permanent: false } };
  } catch (error) {
    if (error instanceof TRPCError && 'NOT_FOUND' === error.code) {
      return showError('invalid_link', 404);
    }

    console.error('Error joining group', error);
    return showError('join_failed', 500);
  }
};

import { createDatabaseGroup, createDatabaseUser } from '~/tests/helpers/databaseFactories';

import { expect, test } from './fixtures';

const inviteLink = (publicId: string) => `/join-group?groupId=${publicId}`;

test('tells a signed-out visitor about the invite and keeps the link', async ({
  browser,
  baseURL,
  scenario,
}) => {
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    await page.goto(inviteLink(scenario.group.publicId));

    await expect(page).toHaveURL(/\/auth\/signin/);
    expect(new URL(page.url()).searchParams.get('callbackUrl')).toBe(
      inviteLink(scenario.group.publicId),
    );
    await expect(page.getByText(/You have been invited to join a group/)).toBeVisible();
  } finally {
    await context.close();
  }
});

test('joins the group from the link, and opens it again on a second visit', async ({
  page,
  db,
  scenario,
  uniqueName,
}) => {
  const host = await createDatabaseUser(db, { name: 'E2E Host' });
  try {
    const group = await createDatabaseGroup(db, host.id, [], { name: `${uniqueName} invite` });

    await page.goto(inviteLink(group.publicId));
    await expect(page).toHaveURL(new RegExp(`/groups/${group.id}$`));
    await expect(page.getByText(group.name)).toBeVisible();

    await page.goto(inviteLink(group.publicId));
    await expect(page).toHaveURL(new RegExp(`/groups/${group.id}$`));
    await expect(page.getByText(group.name)).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(
      await db.groupUser.count({ where: { groupId: group.id, userId: scenario.owner.id } }),
    ).toBe(1);
  } finally {
    await db.group.deleteMany({ where: { userId: host.id } });
    await db.user.delete({ where: { id: host.id } });
  }
});

test('explains an invalid invite link', async ({ page }) => {
  await page.goto(inviteLink('unknown'));

  await expect(page.getByText(/invite link is not valid/i)).toBeVisible();
  await page.getByRole('link', { name: 'Go to groups' }).click();
  await expect(page).toHaveURL(/\/groups$/);
});

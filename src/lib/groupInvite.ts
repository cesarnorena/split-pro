const GROUP_INVITE_PATH = /^(\/[^/]+)?\/join-group$/;

/** Whether a sign-in callback URL (relative or absolute, optionally localised) is a group invite. */
export const isGroupInviteUrl = (callbackUrl?: string) => {
  if (!callbackUrl) {
    return false;
  }

  try {
    return GROUP_INVITE_PATH.test(new URL(callbackUrl, 'http://localhost').pathname);
  } catch {
    return false;
  }
};

/**
 * Reads and checks the configuration. The API key comes only from the
 * environment, so it never ends up in the repository or in tool output.
 */
export const readConfig = (env: NodeJS.ProcessEnv) => {
  const baseUrl = env.SPLITPRO_URL?.trim();
  const apiKey = env.SPLITPRO_API_KEY?.trim();

  if (!baseUrl) {
    throw new Error('Set SPLITPRO_URL to your SplitPro address, e.g. https://splitpro.example.com');
  }
  if (!apiKey) {
    throw new Error('Set SPLITPRO_API_KEY to a key from SplitPro → Account → API keys.');
  }
  if (!apiKey.startsWith('spro_')) {
    throw new Error('SPLITPRO_API_KEY does not look like a SplitPro API key (spro_…).');
  }

  const url = new URL(baseUrl);
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ('https:' !== url.protocol && !('http:' === url.protocol && isLocal)) {
    throw new Error('SPLITPRO_URL must use https:// (plain http is only allowed for localhost).');
  }

  return { baseUrl: url.origin + url.pathname.replace(/\/+$/, ''), apiKey };
};

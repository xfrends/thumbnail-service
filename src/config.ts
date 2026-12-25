export type Config = {
  /** Optional: keys are normally made on the dashboard. Empty means there is none. */
  apiKey: string;
  port: number;
  /** Lets the brand importer read local addresses. Only tests set this. */
  allowPrivateSites?: boolean;
  dataDir: string;
  ai: { base: string; accountId: string; token: string; textModel: string; imageModel: string };
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const apiKey = env.API_KEY?.trim() ?? '';
  if (apiKey && apiKey.length < 16) throw new Error('API_KEY must have at least 16 characters (openssl rand -hex 32)');
  return {
    apiKey,
    port: Number(env.PORT) || 8787,
    dataDir: env.DATA_DIR || 'data',
    ai: {
      base: env.CLOUDFLARE_API_BASE || 'https://api.cloudflare.com/client/v4',
      accountId: env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? '',
      token: env.CLOUDFLARE_API_TOKEN?.trim() ?? '',
      textModel: env.TEXT_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      imageModel: env.IMAGE_MODEL || '@cf/black-forest-labs/flux-1-schnell',
    },
  };
}

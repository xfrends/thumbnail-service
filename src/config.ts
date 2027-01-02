import type { S3Config } from './files.ts';

export type Config = {
  /** Optional: keys are normally made on the dashboard. Empty means there is none. */
  apiKey: string;
  port: number;
  /** Lets the brand importer read local addresses. Only tests set this. */
  allowPrivateSites?: boolean;
  dataDir: string;
  /** Where images go instead of the data directory. */
  s3: S3Config | null;
  ai: { base: string; accountId: string; token: string; textModel: string; imageModel: string };
};

/** All four or none: half a configuration would quietly save images on the local disk. */
function loadS3(env: NodeJS.ProcessEnv): S3Config | null {
  const names = ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const;
  const missing = names.filter((name) => !env[name]?.trim());
  if (missing.length === names.length) return null;
  if (missing.length) throw new Error(`Image storage is only partly configured; missing ${missing.join(', ')}`);
  const [endpoint, bucket, accessKeyId, secretAccessKey] = names.map((name) => env[name]!.trim());
  return { endpoint, bucket, accessKeyId, secretAccessKey };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const apiKey = env.API_KEY?.trim() ?? '';
  if (apiKey && apiKey.length < 16) throw new Error('API_KEY must have at least 16 characters (openssl rand -hex 32)');
  return {
    apiKey,
    port: Number(env.PORT) || 8787,
    dataDir: env.DATA_DIR || 'data',
    s3: loadS3(env),
    ai: {
      base: env.CLOUDFLARE_API_BASE || 'https://api.cloudflare.com/client/v4',
      accountId: env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? '',
      token: env.CLOUDFLARE_API_TOKEN?.trim() ?? '',
      textModel: env.TEXT_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      imageModel: env.IMAGE_MODEL || '@cf/black-forest-labs/flux-1-schnell',
    },
  };
}

// Creates or updates two secrets in k3s over SSH: "ghcr", so the cluster can pull the private image, and "thumbnail-service-r2", where the data is kept. Run it on a computer, not on the node:
//   npm run setup:k3s -- <ssh host>
// Safe to run again: press Enter to keep a token.
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { AwsClient } from 'aws4fetch';

const NAMESPACE = 'apps';
const GITHUB_USER = 'xfrends';
const say = (line: string) => { process.stderr.write(`${line}\n`); };
const [host] = process.argv.slice(2);
const stop = (message: string): never => { say(message); process.exit(1); };
if (!host || host.startsWith('-')) stop('Pemakaian: npm run setup:k3s -- <ssh host>');

function prompter() {
  let muted = false;
  const output = new Writable({ write(chunk, _encoding, done) { if (!muted) process.stderr.write(chunk); done(); } });
  const lines = createInterface({ input: process.stdin, output, terminal: true });
  lines.on('SIGINT', () => { process.stderr.write('\nDibatalkan, tidak ada yang disimpan.\n'); process.exit(130); });
  return {
    /** Typed text is not shown. */
    async hidden(question: string) {
      process.stderr.write(question);
      muted = true;
      try { return await lines.question(''); } finally { muted = false; process.stderr.write('\n'); }
    },
    visible: (question: string) => lines.question(question),
    close: () => lines.close(),
  };
}

/** Secrets travel over stdin, never as arguments. */
function kubectl(command: string, input = '') {
  const result = spawnSync('ssh', ['-o', 'ConnectTimeout=10', host, `sudo -n kubectl -n ${NAMESPACE} ${command}`], { input, encoding: 'utf8' });
  if (result.status !== 0) stop(`kubectl di ${host} gagal: ${result.stderr.trim() || result.error?.message}`);
  return result.stdout;
}
function current(name: string): Record<string, string> {
  const json = kubectl(`get secret ${name} --ignore-not-found -o json`);
  return json.trim() ? Object.fromEntries(Object.entries<string>(JSON.parse(json).data ?? {}).map(([key, value]) => [key, Buffer.from(value, 'base64').toString()])) : {};
}
const secret = (name: string, type: string, stringData: Record<string, string>) => ({ apiVersion: 'v1', kind: 'Secret', metadata: { name, namespace: NAMESPACE }, type, stringData });

const pull = current('ghcr');
const stored = current('thumbnail-service-r2');
const prompt = prompter();

/** Asks until the token is accepted; Enter keeps the stored one. */
async function token(label: string, stored: string | undefined, check: (value: string) => Promise<Response>) {
  while (true) {
    const typed = (await prompt.hidden(`Token ${label}${stored ? ' (Enter = tetap)' : ''}: `)).trim();
    const value = typed || stored;
    if (!value) continue;
    try {
      const { ok, status } = await check(value);
      if (ok) { say('  Diterima'); return value; }
      say(`  Ditolak (HTTP ${status}), coba lagi.`);
    } catch (error) { say(`  Tidak bisa dicek: ${(error as Error).message}`); }
  }
}

const storedPull = pull['.dockerconfigjson'] ? JSON.parse(pull['.dockerconfigjson']).auths?.['ghcr.io']?.password : undefined;
const github = await token('GitHub classic, scope read:packages', storedPull, (value) =>
  fetch(`https://ghcr.io/token?scope=repository:${GITHUB_USER}/thumbnail-service:pull&service=ghcr.io`, { headers: { Authorization: `Basic ${Buffer.from(`${GITHUB_USER}:${value}`).toString('base64')}` } }));

/** Asks until the bucket can be written, read and cleaned up with these keys. */
async function storage(): Promise<Record<string, string>> {
  while (true) {
    const ask = async (label: string, name: string, hidden: boolean) =>
      (await (hidden ? prompt.hidden(`${label}${stored[name] ? ' (Enter = tetap)' : ''}: `) : prompt.visible(`${label}${stored[name] ? ` [${stored[name]}]` : ''}: `))).trim() || stored[name] || '';
    const values = {
      S3_ENDPOINT: (await ask('Endpoint R2 (https://<account id>.r2.cloudflarestorage.com)', 'S3_ENDPOINT', false)).replace(/\/+$/, ''),
      S3_BUCKET: await ask('Nama bucket', 'S3_BUCKET', false),
      S3_ACCESS_KEY_ID: await ask('Access Key ID', 'S3_ACCESS_KEY_ID', true),
      S3_SECRET_ACCESS_KEY: await ask('Secret Access Key', 'S3_SECRET_ACCESS_KEY', true),
    };
    try {
      const client = new AwsClient({ accessKeyId: values.S3_ACCESS_KEY_ID, secretAccessKey: values.S3_SECRET_ACCESS_KEY, service: 's3', region: 'auto', retries: 1 });
      const url = `${values.S3_ENDPOINT}/${values.S3_BUCKET}/setup-check`;
      for (const method of ['PUT', 'GET', 'DELETE']) {
        const { ok, status } = await client.fetch(url, { method, ...(method === 'PUT' ? { body: 'ok' } : {}) });
        if (!ok) throw new Error(`${method} ditolak (HTTP ${status})`);
      }
      say('  Diterima');
      return values;
    } catch (error) { say(`  Tidak bisa dipakai: ${(error as Error).message}. Coba lagi.`); }
  }
}
const r2 = await storage();
prompt.close();

const item = secret('ghcr', 'kubernetes.io/dockerconfigjson', { '.dockerconfigjson': JSON.stringify({ auths: { 'ghcr.io': { username: GITHUB_USER, password: github } } }) });
// Server-side, so no copy of the values ends up in a last-applied annotation.
for (const each of [item, secret('thumbnail-service-r2', 'Opaque', r2)]) kubectl('apply --server-side --force-conflicts -f -', JSON.stringify(each));
say('\nSelesai. Lanjutkan: kubectl apply -f k8s/thumbnail-service.yaml');

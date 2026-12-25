// Creates or updates the secret "ghcr" in k3s over SSH, so the cluster can pull the private image. Run it on a computer, not on the node:
//   npm run setup:k3s -- <ssh host>
// Safe to run again: press Enter to keep a token.
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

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
prompt.close();

const item = secret('ghcr', 'kubernetes.io/dockerconfigjson', { '.dockerconfigjson': JSON.stringify({ auths: { 'ghcr.io': { username: GITHUB_USER, password: github } } }) });
// Server-side, so no copy of the values ends up in a last-applied annotation.
kubectl('apply --server-side --force-conflicts -f -', JSON.stringify(item));
say('\nSelesai. Lanjutkan: kubectl apply -f k8s/thumbnail-service.yaml');

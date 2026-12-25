import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { AppError } from './errors.ts';
import type { Account, ApiKey, Store } from './store.ts';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
/** Compares in constant time, whatever the lengths. */
export const same = (left: string, right: string) => timingSafeEqual(Buffer.from(sha256(left)), Buffer.from(sha256(right)));

const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }; // 32 MB a hash
const derive = (password: string, salt: Buffer) => new Promise<Buffer>((resolve, reject) =>
  scrypt(password.normalize('NFKC'), salt, 32, COST, (error, key) => (error ? reject(error) : resolve(key))));

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt:${salt.toString('base64url')}:${(await derive(password, salt)).toString('base64url')}`;
}
async function checkPassword(password: string, hash: string) {
  const [, salt, key] = hash.split(':');
  return timingSafeEqual(await derive(password, Buffer.from(salt, 'base64url')), Buffer.from(key, 'base64url'));
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_SECRET = /^[A-Z2-7]{32}$/;
export const newTotpSecret = () => Array.from(randomBytes(32), (byte) => ALPHABET[byte & 31]).join(''); // 160 bits
function base32(secret: string) {
  const bits = Array.from(secret, (letter) => ALPHABET.indexOf(letter).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
}
const STEP = 30_000;
/** RFC 6238 with what every authenticator app supports: SHA-1, 6 digits, 30 seconds. */
export function totp(secret: string, step: number) {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', base32(secret)).update(counter).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** The time step a code belongs to, or null. One step either way is allowed for clocks that differ. */
export function totpStep(secret: string, code: string, now = Date.now()) {
  const current = Math.floor(now / STEP);
  return [current, current - 1, current + 1].find((step) => same(totp(secret, step), code)) ?? null;
}

const ATTEMPTS = 5;
const WINDOW = 15 * 60_000;
const QUEUE = 10;
const MAX_KEYS = 50;
const BAD_CODE = 'Code does not match. Check that your phone clock is correct, then try the latest code';
export const CLOSED = 'Registration is closed, an account already exists';
export const SESSION_DAYS = 7;

/** The one dashboard account: email, password and, when turned on in the settings, TOTP. The first visitor registers it, after that registration is closed. */
export class Auth {
  private store: Store;
  private attempts = new Map<string, { count: number; until: number }>();
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;

  constructor(store: Store) { this.store = store; }

  get registered() { return this.store.account() !== null; }

  /** One hash at a time: many at once would use up the container's memory. */
  private async inTurn<T>(work: () => Promise<T>): Promise<T> {
    if (this.waiting >= QUEUE) throw new AppError(429, 'Server is busy, try again shortly');
    this.waiting += 1;
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result.finally(() => { this.waiting -= 1; });
  }

  private startSession(account: Account) {
    const token = randomBytes(32).toString('base64url');
    this.store.addSession(sha256(token), account.id, Date.now() + SESSION_DAYS * 86_400_000);
    return token;
  }

  /** Creates the account and signs in. */
  register(input: { email: string; password: string }) {
    return this.inTurn(async () => {
      if (this.registered) throw new AppError(409, CLOSED);
      const account = { id: randomUUID(), email: input.email.toLowerCase(), passwordHash: await hashPassword(input.password), totpSecret: null };
      if (!this.store.createAccount(account)) throw new AppError(409, CLOSED);
      return this.startSession(account);
    });
  }

  /** Counted before the check, so parallel guesses do not slip through. */
  private count(client: string) {
    const now = Date.now();
    if (this.attempts.size >= 10_000) for (const [key, { until }] of this.attempts) if (until <= now) this.attempts.delete(key);
    const entry = this.attempts.get(client);
    if (!entry || entry.until <= now) { this.attempts.set(client, { count: 1, until: now + WINDOW }); return; }
    if (entry.count >= ATTEMPTS) throw new AppError(429, `Too many attempts. Try again in ${Math.ceil((entry.until - now) / 60_000)} min`);
    entry.count += 1;
  }

  /** A session token, or null when email and password are right and the TOTP code is still needed. */
  async login(input: { email: string; password: string; code?: string }, client: string) {
    this.count(client);
    const token = await this.inTurn(async () => {
      const account = this.store.account();
      if (!account) throw new AppError(409, 'No account yet, reload the page to register');
      const password = await checkPassword(input.password, account.passwordHash);
      if (!same(input.email.toLowerCase(), account.email) || !password) throw new AppError(401, 'Incorrect email or password');
      if (account.totpSecret) {
        if (!input.code) return null;
        const step = totpStep(account.totpSecret, input.code.replace(/\s/g, ''));
        // A code works once.
        if (step === null || !this.store.useTotpStep(account.id, step)) throw new AppError(401, 'Code is incorrect or already used');
      }
      return this.startSession(account);
    });
    if (token) this.attempts.delete(client);
    return token;
  }

  /** Turns TOTP on or replaces the app (with a code that proves it has the secret), or off. Needs the password and ends the other sessions. */
  async setTotp(input: { password: string; totp?: { secret: string; code: string } }, token: string) {
    this.count('settings');
    await this.inTurn(async () => {
      const account = this.store.account();
      if (!account || !await checkPassword(input.password, account.passwordHash)) throw new AppError(422, 'Incorrect password');
      if (!account.totpSecret && !input.totp) throw new AppError(409, 'TOTP is already disabled');
      const step = input.totp ? totpStep(input.totp.secret, input.totp.code.replace(/\s/g, '')) : 0;
      if (step === null) throw new AppError(422, BAD_CODE);
      this.store.setTotp(account.id, input.totp?.secret ?? null, step);
      this.store.removeOtherSessions(sha256(token));
    });
    this.attempts.delete('settings');
  }

  /** Changes the email, the password or both. Needs the current password; a new password ends the other sessions. */
  async changeAccount(input: { password: string; email?: string; new_password?: string }, token: string) {
    this.count('settings');
    await this.inTurn(async () => {
      const account = this.store.account();
      if (!account || !await checkPassword(input.password, account.passwordHash)) throw new AppError(422, 'Current password is incorrect');
      this.store.updateAccount(account.id, input.email?.toLowerCase() ?? account.email, input.new_password ? await hashPassword(input.new_password) : account.passwordHash);
      if (input.new_password) this.store.removeOtherSessions(sha256(token));
    });
    this.attempts.delete('settings');
  }

  /** A key for the API. This is the only time the key itself is known; it is random enough for a plain hash. */
  createKey(name: string): ApiKey & { key: string } {
    const keys = this.store.apiKeys();
    if (keys.length >= MAX_KEYS) throw new AppError(422, `Limit of ${MAX_KEYS} keys reached, revoke unused ones first`);
    if (keys.some((item) => item.name.toLowerCase() === name.toLowerCase())) throw new AppError(409, `A key named "${name}" already exists`);
    const key = `thumb_${randomBytes(32).toString('base64url')}`;
    const item = { id: randomUUID(), name, hint: `${key.slice(0, 10)}…${key.slice(-4)}`, created_at: new Date().toISOString(), last_used_at: null };
    this.store.addApiKey(item, sha256(key));
    return { ...item, key };
  }
  validKey(key: string) { return this.store.useApiKey(sha256(key)); }

  valid(token: string | undefined) { return Boolean(token && this.store.hasSession(sha256(token))); }
  otherSessions(token: string) { return this.store.countOtherSessions(sha256(token)); }
  endOtherSessions(token: string) { this.store.removeOtherSessions(sha256(token)); }
  logout(token: string | undefined) { if (token) this.store.removeSession(sha256(token)); }
}

/** Who is asking, for the attempt limit. Cloudflare sets its header itself; without the tunnel it is the socket. */
export function clientOf(header: string | undefined, socket: string | undefined) {
  const address = header?.trim() || socket || 'unknown';
  // One IPv6 customer has a whole /64.
  return address.includes(':') && !address.includes('.') ? address.split(':').slice(0, 4).join(':') : address.slice(0, 64);
}

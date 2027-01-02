import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BASE, FIRST_BRAND, type Brand, type Design } from './brand.ts';
import { LocalFiles, type Files } from './files.ts';
import type { Tone } from './templates.ts';

export type Version = {
  version: number; template: string; headline: string; scene: string | null; comment: string | null;
  from_version: number | null; card: string; art: string | null; art_tone: Tone | null; created_at: string;
};
/** Only a drawn picture has a background it was drawn on. */
export const isUpload = ({ art, art_tone }: Pick<Version, 'art' | 'art_tone'>) => art !== null && art_tone === null;
export type Thumbnail = {
  id: number; title: string; summary: string | null; category: string; tags: string[];
  /** The saved brand, or null for one sent with the request; `design` is how it looked when the thumbnail was made. */
  brand_id: string | null; design: Design;
  created_at: string; versions: Version[];
};
export type Account = { id: string; email: string; passwordHash: string; totpSecret: string | null };
/** What may be shown of a key. The key itself is never stored, only its hash. */
export type ApiKey = { id: string; name: string; hint: string; created_at: string; last_used_at: string | null };
export type NewThumbnail = Pick<Thumbnail, 'title' | 'summary' | 'category' | 'tags' | 'brand_id' | 'design'>;

// Older databases also have slug and applied_version, which nothing uses any more.
const COLUMNS = 'id, title, summary, category, tags, brand_id, design, created_at';

/** Metadata in SQLite, images as files next to it unless another place is given. */
export class Store {
  private db: DatabaseSync;
  private files: Files;

  constructor(dataDir: string, files: Files = new LocalFiles(join(dataDir, 'images'))) {
    this.files = files;
    mkdirSync(dataDir, { recursive: true });
    const file = join(dataDir, 'thumbnails.db');
    // Platform keys are in here, so only the owner may read it. SQLite gives its other files the same mode.
    closeSync(openSync(file, 'a'));
    for (const name of [file, `${file}-wal`, `${file}-shm`]) try { chmodSync(name, 0o600); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    this.db = new DatabaseSync(file);
    this.db.exec(`
      -- Litestream, when it runs next to this, locks the database for a moment now and then.
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS thumbnails (
        id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, summary TEXT, category TEXT NOT NULL,
        tags TEXT NOT NULL, brand_id TEXT, design TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS brands (id TEXT PRIMARY KEY, design TEXT NOT NULL, is_default INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS versions (
        thumbnail_id INTEGER NOT NULL REFERENCES thumbnails(id) ON DELETE CASCADE, version INTEGER NOT NULL,
        template TEXT NOT NULL, headline TEXT NOT NULL, scene TEXT, comment TEXT, from_version INTEGER,
        card TEXT NOT NULL, art TEXT, art_tone TEXT, created_at TEXT NOT NULL, PRIMARY KEY (thumbnail_id, version)
      );
      CREATE TABLE IF NOT EXISTS account (
        only INTEGER PRIMARY KEY CHECK (only = 1), id TEXT NOT NULL UNIQUE, email TEXT NOT NULL, password_hash TEXT NOT NULL,
        totp_secret TEXT, totp_step INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES account(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, hint TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_used_at TEXT
      );
      CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
      -- The key of a website that thumbnails could once be applied to.
      DELETE FROM settings WHERE name = 'site';`);
    if (!this.brands().length) this.saveBrand(FIRST_BRAND);
  }

  brands(): Brand[] {
    return this.db.prepare('SELECT * FROM brands ORDER BY is_default DESC, id').all()
      .map((row: any) => ({ id: row.id, is_default: Boolean(row.is_default), ...BASE, ...JSON.parse(row.design) }));
  }

  brand(id?: string): Brand | null {
    return this.brands().find((brand) => (id === undefined ? brand.is_default : brand.id === id)) ?? null;
  }

  /** Insert or overwrite. There is always exactly one default. */
  saveBrand({ id, is_default, ...design }: Brand) {
    if (is_default) this.db.prepare('UPDATE brands SET is_default = 0').run();
    this.db.prepare('INSERT INTO brands (id, design, is_default) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET design = excluded.design, is_default = excluded.is_default')
      .run(id, JSON.stringify(design), Number(is_default));
  }

  removeBrand(id: string) { this.db.prepare('DELETE FROM brands WHERE id = ?').run(id); }

  private versions(id: number) {
    return this.db.prepare('SELECT version, template, headline, scene, comment, from_version, card, art, art_tone, created_at FROM versions WHERE thumbnail_id = ? ORDER BY version').all(id) as unknown as Version[];
  }

  private map(row: any): Thumbnail {
    return { ...row, tags: JSON.parse(row.tags), design: { ...BASE, ...JSON.parse(row.design) }, versions: this.versions(row.id) };
  }

  /** Without the ones whose first version is still being made. */
  list(): Thumbnail[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM thumbnails WHERE EXISTS (SELECT 1 FROM versions WHERE thumbnail_id = thumbnails.id) ORDER BY id DESC`).all().map((row) => this.map(row));
  }

  get(id: number): Thumbnail | null {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM thumbnails WHERE id = ?`).get(id);
    return row ? this.map(row) : null;
  }

  create(input: NewThumbnail): number {
    const result = this.db.prepare('INSERT INTO thumbnails (title, summary, category, tags, brand_id, design, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(input.title, input.summary, input.category, JSON.stringify(input.tags), input.brand_id, JSON.stringify(input.design), new Date().toISOString());
    return Number(result.lastInsertRowid);
  }

  /** The number is picked inside the INSERT, so two versions made at the same time do not clash. */
  addVersion(id: number, version: Omit<Version, 'version' | 'created_at'>) {
    this.db.prepare(`INSERT INTO versions (thumbnail_id, version, template, headline, scene, comment, from_version, card, art, art_tone, created_at)
      SELECT ?, COALESCE(MAX(version), 0) + 1, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM versions WHERE thumbnail_id = ?`)
      .run(id, version.template, version.headline, version.scene, version.comment, version.from_version, version.card, version.art, version.art_tone, new Date().toISOString(), id);
  }

  async remove(thumbnail: Thumbnail) {
    this.db.prepare('DELETE FROM thumbnails WHERE id = ?').run(thumbnail.id);
    const names = new Set(thumbnail.versions.flatMap((version) => [version.card, version.art]).filter((name) => name !== null));
    await Promise.all([...names].map((name) => this.files.remove(name)));
  }

  async saveFile(bytes: Buffer, extension: 'png' | 'jpg') {
    const name = `${randomUUID()}.${extension}`;
    await this.files.save(name, bytes);
    return name;
  }

  readFile(name: string) {
    return this.files.read(name);
  }

  account(): Account | null {
    return (this.db.prepare('SELECT id, email, password_hash AS passwordHash, totp_secret AS totpSecret FROM account').get() as Account | undefined) ?? null;
  }

  /** False when there is an account already. */
  createAccount({ id, email, passwordHash, totpSecret }: Account) {
    return this.db.prepare('INSERT OR IGNORE INTO account (only, id, email, password_hash, totp_secret) VALUES (1, ?, ?, ?, ?)').run(id, email, passwordHash, totpSecret).changes === 1;
  }

  /** Its sessions go with it. */
  removeAccount() { this.db.prepare('DELETE FROM account').run(); }

  updateAccount(accountId: string, email: string, passwordHash: string) {
    this.db.prepare('UPDATE account SET email = ?, password_hash = ? WHERE id = ?').run(email, passwordHash, accountId);
  }

  /** `step` is the one of the code just used, so it does not work again. */
  setTotp(accountId: string, secret: string | null, step: number) {
    this.db.prepare('UPDATE account SET totp_secret = ?, totp_step = ? WHERE id = ?').run(secret, step, accountId);
  }

  addSession(tokenHash: string, accountId: string, expiresAt: number) {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
    this.db.prepare('INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)').run(tokenHash, accountId, expiresAt);
  }

  hasSession(tokenHash: string) {
    return this.db.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?').get(tokenHash, Date.now()) !== undefined;
  }

  countOtherSessions(tokenHash: string) {
    return (this.db.prepare('SELECT count(*) AS count FROM sessions WHERE token_hash <> ? AND expires_at > ?').get(tokenHash, Date.now()) as { count: number }).count;
  }

  removeOtherSessions(tokenHash: string) { this.db.prepare('DELETE FROM sessions WHERE token_hash <> ?').run(tokenHash); }

  removeSession(tokenHash: string) { this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash); }

  /** False when this step, or a later one, was used before. */
  useTotpStep(accountId: string, step: number) {
    return this.db.prepare('UPDATE account SET totp_step = ? WHERE id = ? AND totp_step < ?').run(step, accountId, step).changes === 1;
  }

  apiKeys() {
    return this.db.prepare('SELECT id, name, hint, created_at, last_used_at FROM api_keys ORDER BY created_at DESC, rowid DESC').all() as unknown as ApiKey[];
  }

  addApiKey({ id, name, hint, created_at }: ApiKey, keyHash: string) {
    this.db.prepare('INSERT INTO api_keys (id, name, hint, key_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(id, name, hint, keyHash, created_at);
  }

  removeApiKey(id: string) { return this.db.prepare('DELETE FROM api_keys WHERE id = ?').run(id).changes === 1; }

  /** Whether the key exists. Its last use is written at most once a minute. */
  useApiKey(keyHash: string) {
    const row = this.db.prepare('SELECT id, last_used_at FROM api_keys WHERE key_hash = ?').get(keyHash) as { id: string; last_used_at: string | null } | undefined;
    if (!row) return false;
    if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 60_000) this.db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
    return true;
  }

  setting(name: string): unknown {
    const row = this.db.prepare('SELECT value FROM settings WHERE name = ?').get(name) as { value: string } | undefined;
    return row ? JSON.parse(row.value) : null;
  }

  saveSetting(name: string, value: object) {
    this.db.prepare('INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value').run(name, JSON.stringify(value));
  }

  removeSetting(name: string) { this.db.prepare('DELETE FROM settings WHERE name = ?').run(name); }

  close() { this.db.close(); }
}

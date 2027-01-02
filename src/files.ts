import { mkdirSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AwsClient } from 'aws4fetch';

/** Where the images are. Names are random, and a file never changes once it is saved. */
export interface Files {
  save(name: string, bytes: Buffer): Promise<void>;
  read(name: string): Promise<Buffer>;
  /** Fine when it is gone already. */
  remove(name: string): Promise<void>;
}

export class LocalFiles implements Files {
  private dir: string;
  constructor(dir: string) { this.dir = dir; mkdirSync(dir, { recursive: true }); }
  save(name: string, bytes: Buffer) { return writeFile(join(this.dir, name), bytes); }
  read(name: string) { return readFile(join(this.dir, name)); }
  remove(name: string) { return rm(join(this.dir, name), { force: true }); }
}

export type S3Config = { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string };

/** Any S3-compatible storage, such as Cloudflare R2. Network and server errors are tried again by the client. */
export class S3Files implements Files {
  private client: AwsClient;
  private base: string;
  constructor({ endpoint, bucket, accessKeyId, secretAccessKey }: S3Config) {
    this.client = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'auto', retries: 3 });
    this.base = `${endpoint.replace(/\/+$/, '')}/${bucket}/images/`;
  }

  private async send(method: string, name: string, body?: Buffer) {
    const response = await this.client.fetch(this.base + encodeURIComponent(name), {
      method, signal: AbortSignal.timeout(30_000),
      ...(body ? { body: new Uint8Array(body), headers: { 'Content-Type': name.endsWith('.png') ? 'image/png' : 'image/jpeg' } } : {}),
    });
    if (!response.ok && !(method === 'DELETE' && response.status === 404)) throw new Error(`Image storage: ${method} ${name} failed (HTTP ${response.status})`);
    return Buffer.from(await response.arrayBuffer());
  }

  async save(name: string, bytes: Buffer) { await this.send('PUT', name, bytes); }
  read(name: string) { return this.send('GET', name); }
  async remove(name: string) { await this.send('DELETE', name); }
}

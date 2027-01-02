import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { BASE } from '../src/brand.ts';
import { loadConfig } from '../src/config.ts';
import { S3Files } from '../src/files.ts';
import { Store } from '../src/store.ts';

const objects = new Map<string, { bytes: Buffer; type?: string }>();
let server: Server; let files: S3Files; let failures: number; let denied: boolean;

before(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(chunk)).on('end', () => {
      const send = (status: number, body?: Buffer) => { response.writeHead(status); response.end(body); };
      if (failures > 0) { failures--; return send(503); }
      if (denied || !/^AWS4-HMAC-SHA256 Credential=id\/\d{8}\/auto\/s3\/aws4_request/.test(request.headers.authorization ?? '')) return send(403);
      const key = request.url!;
      if (request.method === 'PUT') { objects.set(key, { bytes: Buffer.concat(chunks), type: request.headers['content-type'] }); return send(200); }
      if (request.method === 'DELETE') return send(objects.delete(key) ? 204 : 404);
      const found = objects.get(key);
      return found ? send(200, found.bytes) : send(404);
    });
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  files = new S3Files({ endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, bucket: 'thumbs', accessKeyId: 'id', secretAccessKey: 'secret' });
});
after(() => server.close());
beforeEach(() => { objects.clear(); failures = 0; denied = false; });

test('images in S3 come back unchanged, and can be removed twice', async () => {
  const bytes = Buffer.from([0, 255, 1, 254]);
  await files.save('a.png', bytes);
  assert.deepEqual(objects.get('/thumbs/images/a.png'), { bytes, type: 'image/png' });
  assert.deepEqual(await files.read('a.png'), bytes);
  await files.remove('a.png');
  await files.remove('a.png');
  assert.equal(objects.size, 0);
  await assert.rejects(files.read('a.png'), /HTTP 404/);
});

test('a storage that is briefly down is tried again, a refusal is not hidden', async () => {
  failures = 2;
  await files.save('b.jpg', Buffer.from('b'));
  assert.equal(objects.get('/thumbs/images/b.jpg')?.type, 'image/jpeg');
  denied = true;
  await assert.rejects(files.save('c.jpg', Buffer.from('c')), /HTTP 403/);
});

test('with S3 no image is left on the local disk', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'thumb-'));
  const store = new Store(dir, files);
  try {
    const id = store.create({ title: 'T', summary: null, category: 'Blog', tags: [], brand_id: null, design: { ...BASE, name: 'Test' } });
    const card = await store.saveFile(Buffer.from('card'), 'png');
    store.addVersion(id, { template: 'type', headline: 'T', scene: null, comment: null, from_version: null, card, art: null, art_tone: null });
    assert.equal(String(await store.readFile(card)), 'card');
    assert.ok((await readdir(dir)).every((name) => name.startsWith('thumbnails.db')));
    await store.remove(store.get(id)!);
    assert.equal(objects.size, 0);
  } finally { store.close(); await rm(dir, { recursive: true }); }
});

test('S3 is configured completely or not at all', () => {
  assert.equal(loadConfig({}).s3, null);
  assert.throws(() => loadConfig({ S3_BUCKET: 'thumbs', S3_ENDPOINT: 'https://example.com' }), /missing S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY/);
  assert.equal(loadConfig({ S3_BUCKET: 'thumbs', S3_ENDPOINT: 'https://example.com', S3_ACCESS_KEY_ID: 'a', S3_SECRET_ACCESS_KEY: 'b' }).s3?.bucket, 'thumbs');
});

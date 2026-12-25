import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import sharp from 'sharp';
import { inlineBrand } from '../src/brand.ts';
import { declarations, extractDesign, matchFont, readColors, sortLogo, toHex } from '../src/extract.ts';
import { fetchPublic, isPublicAddress } from '../src/fetch-public.ts';

const HTML = `<!doctype html><html><head><title>Beranda | Toko Contoh</title><meta property="og:site_name" content="Toko Contoh">
<link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/missing.css"><link rel="icon" type="image/svg+xml" href="/icon.svg"></head>
<body class="bg-page"><header><a href="/"><svg viewBox="0 0 120 40" width="120" height="40" fill="currentColor"><rect x="4" y="8" width="60" height="20"/></svg></a></header>
<img src="/icon.svg" alt="logo pelanggan"></body></html>`;
const CSS = `/* } */ :root{--color-primary:oklch(0.55 0.2 145);--radius:.5rem;--ink:#111418}
.bg-page{background-color:#fafaf7}body{color:var(--ink);font-family:"Montserrat Variable",sans-serif}h1,h2{font-family:'Source Serif Pro',serif}
@media (prefers-color-scheme:dark){body{background:#0c0d0e url("data:image/png;base64,a;b}c")}}.wp{--wp--preset--color--vivid-red:#cf2e2e}`;
let server: Server; let base: string;

before(async () => {
  server = createServer((request, response) => {
    const send = (type: string, body: string | Buffer, headers = {}) => response.writeHead(200, { 'Content-Type': type, ...headers }).end(body);
    if (request.url === '/') return send('text/html', gzipSync(HTML), { 'Content-Encoding': 'gzip' });
    if (request.url === '/a.css') return send('text/css', CSS);
    if (request.url === '/icon.svg') return send('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><circle cx="32" cy="32" r="28" fill="#d33"/></svg>');
    if (request.url === '/bomb') return send('text/html', gzipSync(Buffer.alloc(20_000_000)), { 'Content-Encoding': 'gzip' });
    if (request.url === '/loop') return response.writeHead(302, { Location: '/loop' }).end();
    if (request.url === '/file') return send('application/pdf', 'x');
    response.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

test('a site gives colours, fonts, corners, name and logo that fit a brand', async () => {
  const { design, found } = await extractDesign(base, true);
  assert.equal(design.name, 'Toko Contoh');
  assert.equal(design.accent, toHex('oklch(0.55 0.2 145)'));
  assert.deepEqual([design.dark, design.light, design.radius], ['#0c0d0e', '#fafaf7', 16]);
  assert.deepEqual(found.body_font, { site: 'Montserrat', id: 'poppins', exact: false });
  assert.deepEqual([design.heading_font, found.heading_font?.exact], ['source-serif-4', true]);
  assert.ok(design.logo && design.logo_dark && design.logo !== design.logo_dark, 'a one-colour logo works on both backgrounds');
  assert.ok(found.logos.some(({ source }) => source !== 'Site header'));
  assert.ok(inlineBrand.safeParse(design).success);
});

test('only public addresses can be read, also after DNS and redirects', async () => {
  for (const address of ['127.0.0.1', '10.0.0.2', '10.43.0.1', '192.168.1.2', '172.20.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:a00:1::']) assert.equal(isPublicAddress(address), false, address);
  for (const address of ['1.1.1.1', '172.67.134.162', '2606:4700::6810:84e5']) assert.equal(isPublicAddress(address), true, address);
  for (const url of [base, 'http://127.0.0.1', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://localhost/', 'https://example.com:6443/', 'file:///etc/passwd', 'http://a:b@example.com/']) {
    await assert.rejects(extractDesign(url), { status: 422 }, url);
  }
});

test('bad answers from a site give a clear error', async () => {
  const signal = AbortSignal.timeout(5000);
  await assert.rejects(fetchPublic(`${base}/bomb`, { maxBytes: 1_000_000, signal, allowPrivate: true }), /too large/);
  await assert.rejects(extractDesign(`${base}/loop`, true), /redirects too many/);
  await assert.rejects(extractDesign(`${base}/file`, true), /not a web page/);
  await assert.rejects(extractDesign(`${base}/nothing`, true), /HTTP 404/);
  await assert.rejects(extractDesign('http://', true), /Invalid URL/);
});

test('colours, fonts and logos are read the way sites write them', async () => {
  assert.equal(toHex('222 47% 11%'), '#0f1729'); assert.equal(toHex('light-dark(#fff, rgb(0 0 0))', true), '#000000');
  assert.equal(toHex('rgb(0 0 0 / .5)'), null); assert.equal(toHex('rgb('), null); assert.equal(toHex('none'), null);
  assert.equal(readColors(declarations(':root{--a:var(--b);--b:var(--a);--primary:var(--x,#0055ff)}'), null).accent, '#0055ff');
  assert.equal(matchFont('Inter').exact, true); assert.equal(matchFont('Playfair Display').id, 'source-serif-4');
  const picture = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#ffffff' } }).png().toBuffer();
  assert.deepEqual(Object.values((await sortLogo(picture))!).map(Boolean), [true, false], 'a white box is not for a dark card');
  assert.equal(await sortLogo(Buffer.from('nope')), null);
});

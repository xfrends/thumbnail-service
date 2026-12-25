import { lookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { AppError } from './errors.ts';

const privateV4 = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]] as const) privateV4.addSubnet(net, bits, 'ipv4');
const globalV6 = new BlockList(); globalV6.addSubnet('2000::', 3, 'ipv6');
const specialV6 = new BlockList(); // Teredo and other special ranges, documentation, 6to4
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) specialV6.addSubnet(net, bits, 'ipv6');

export const isPublicAddress = (address: string) => {
  const family = isIP(address);
  if (family === 4) return !privateV4.check(address, 'ipv4');
  return family === 6 && globalV6.check(address, 'ipv6') && !specialV6.check(address, 'ipv6');
};

const PRIVATE = 'This address is not allowed; public sites only';
/** Checked on the address that is really connected to, so a DNS answer cannot change in between. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 4);
    if (!addresses.length || !addresses.every(({ address }) => isPublicAddress(address))) return callback(new AppError(422, PRIVATE), '', 4);
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

export type Fetched = { url: string; type: string; body: Buffer };
/** `allowPrivate` is only for tests. */
export type FetchOptions = { maxBytes: number; signal: AbortSignal; allowPrivate?: boolean };

const once = (url: URL, { maxBytes, signal, allowPrivate }: FetchOptions) => new Promise<Fetched | { redirect: string }>((resolve, reject) => {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return reject(new AppError(422, 'URL must use http or https'));
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // A literal address never reaches `lookup`.
  if (!allowPrivate && (url.port || (isIP(host) && !isPublicAddress(host)))) return reject(new AppError(422, PRIVATE));
  const request = (url.protocol === 'https:' ? https : http).get(url, {
    signal, agent: false, ...(allowPrivate ? {} : { lookup: publicLookup }),
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; thumbnail-service)', Accept: '*/*', 'Accept-Encoding': 'gzip, br' },
  }, (response) => {
    const status = response.statusCode ?? 0;
    if (status >= 300 && status < 400 && response.headers.location) { response.destroy(); return resolve({ redirect: response.headers.location }); }
    if (status !== 200) { response.destroy(); return reject(new AppError(422, `The site responded with HTTP ${status}`)); }
    const encoding = response.headers['content-encoding'];
    const decoder = encoding === 'gzip' ? createGunzip() : encoding === 'br' ? createBrotliDecompress() : encoding === 'deflate' ? createInflate() : null;
    const stream = decoder ? response.pipe(decoder) : response;
    const chunks: Buffer[] = []; let size = 0;
    const fail = (error: Error) => { request.destroy(); reject(error); };
    response.on('error', fail);
    // Counted after decompression.
    stream.on('data', (chunk: Buffer) => { size += chunk.length; if (size > maxBytes) { stream.destroy(); fail(new AppError(422, 'A file on that site is too large')); } else chunks.push(chunk); });
    stream.on('end', () => resolve({ url: url.href, type: response.headers['content-type'] ?? '', body: Buffer.concat(chunks) }));
    stream.on('error', fail);
  });
  request.on('error', reject);
});

export async function fetchPublic(address: string, options: FetchOptions): Promise<Fetched> {
  let url = new URL(address);
  for (let hop = 0; hop < 6; hop += 1) {
    const result = await once(url, options);
    if (!('redirect' in result)) return result;
    url = new URL(result.redirect, url);
  }
  throw new AppError(422, 'The site redirects too many times');
}

// Fetch a PDF from its web source for rendering. Nothing is written to disk here;
// a small in-memory cache avoids downloading the same paper twice in one run.

import { lookup } from 'node:dns/promises';
import net from 'node:net';
import type { PdfProblem } from '../shared/types.ts';
import { rawFetch } from './http.ts';

export const MAX_PDF_BYTES = 150 * 1024 * 1024;

export class PdfFetchError extends Error {
  reason: PdfProblem;
  constructor(reason: PdfProblem, detail: string) {
    super(detail);
    this.reason = reason;
  }
}

const memory = new Map<string, Buffer>();
const MEMORY_LIMIT = 300 * 1024 * 1024;

function remember(url: string, buf: Buffer) {
  memory.delete(url);
  memory.set(url, buf);
  let total = [...memory.values()].reduce((n, b) => n + b.length, 0);
  for (const k of memory.keys()) {
    if (total <= MEMORY_LIMIT) break;
    total -= memory.get(k)!.length;
    memory.delete(k);
  }
}

function isPrivate(ip: string) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v6 = ip.toLowerCase();
  return v6 === '::1' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80') || v6.startsWith('::ffff:127.') || v6 === '::';
}

/** Only public http(s) addresses: the proxy must not be usable to reach the local network. */
export async function assertPublicUrl(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PdfFetchError('no_url', 'That is not a web address.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new PdfFetchError('no_url', 'Only http and https links can be opened.');
  if (process.env.RJA_ALLOW_PRIVATE_URLS === '1') return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (!addrs.length) throw new PdfFetchError('unreachable', `Could not find ${url.hostname}.`);
  if (addrs.some(isPrivate)) throw new PdfFetchError('no_url', 'Links to private or local network addresses are not opened.');
  return url;
}

export async function fetchRemotePdf(pdfUrl: string): Promise<Buffer> {
  const hit = memory.get(pdfUrl);
  if (hit) return hit;
  let current = (await assertPublicUrl(pdfUrl)).href;
  let res: Response | undefined;
  // Follow redirects by hand so every hop is checked.
  for (let i = 0; i < 6; i++) {
    try {
      res = await rawFetch(current, { redirect: 'manual', timeoutMs: 60000, headers: { accept: 'application/pdf,*/*;q=0.8' } });
    } catch (err) {
      throw new PdfFetchError('unreachable', `Could not reach ${new URL(current).host} (${(err as Error).message}).`);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = (await assertPublicUrl(new URL(res.headers.get('location')!, current).href)).href;
      continue;
    }
    break;
  }
  if (!res) throw new PdfFetchError('unreachable', 'Too many redirects.');
  const host = new URL(current).host;
  if (res.status === 401 || res.status === 403 || res.status === 402) throw new PdfFetchError('auth', `${host} asks you to sign in or have access (HTTP ${res.status}).`);
  if (res.status === 404 || res.status === 410) throw new PdfFetchError('unreachable', `${host} says the PDF is not there (HTTP ${res.status}).`);
  if (!res.ok) throw new PdfFetchError('unreachable', `${host} answered HTTP ${res.status}.`);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_PDF_BYTES) throw new PdfFetchError('too_large', 'The PDF is larger than 150 MB.');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_PDF_BYTES) throw new PdfFetchError('too_large', 'The PDF is larger than 150 MB.');
  const head = buf.subarray(0, 1024).toString('latin1');
  if (!head.includes('%PDF-')) {
    const html = /<html|<!doctype html/i.test(head);
    const page = buf.subarray(0, 300000).toString('utf8');
    const title = page.match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i)?.[1] ?? '';
    // A sign-in wall: a password box, a sign-in or access title, or a redirect to a login/SSO address.
    const login =
      html &&
      (/<input[^>]+type=["']?password/i.test(page) ||
        /sign.?in|log.?in|access denied|captcha|verify you are human|institutional access|purchase|subscribe/i.test(title) ||
        /\/(login|signin|sign-in|sso|shibboleth|idp|wayf|auth)\b/i.test(new URL(current).pathname));
    throw new PdfFetchError(login ? 'auth' : 'not_pdf', login ? `${host} sent a sign-in or access page instead of the PDF.` : `${host} sent a web page, not a PDF.`);
  }
  remember(pdfUrl, buf);
  return buf;
}

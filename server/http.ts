// Small HTTP helper for the public metadata services.
// Sends a generic User-Agent and nothing about the user.

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const USER_AGENT = 'reading-journey-app/0.1 (+local research tool)';

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

let fetchImpl: FetchLike = (url, init) => fetch(url, init);
let cacheDir: string | null = null;
const CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 14;

/** Tests swap the network out with this. */
export function setFetch(f: FetchLike) {
  fetchImpl = f;
}

export function setCacheDir(dir: string | null) {
  cacheDir = dir;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function rawFetch(url: string, init: RequestInit & { timeoutMs?: number } = {}) {
  const { timeoutMs = 20000, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (!headers.has('user-agent')) headers.set('user-agent', USER_AGENT);
  return fetchImpl(url, { ...rest, headers, signal: rest.signal ?? AbortSignal.timeout(timeoutMs), redirect: rest.redirect ?? 'follow' });
}

async function cached(url: string, kind: 'json' | 'text'): Promise<unknown | undefined> {
  if (!cacheDir) return undefined;
  const file = path.join(cacheDir, createHash('sha1').update(kind + url).digest('hex') + '.json');
  try {
    const entry = JSON.parse(await readFile(file, 'utf8'));
    if (Date.now() - entry.at < CACHE_TTL_MS) return entry.body;
  } catch {
    /* miss */
  }
  return undefined;
}

async function remember(url: string, kind: 'json' | 'text', body: unknown) {
  if (!cacheDir) return;
  const file = path.join(cacheDir, createHash('sha1').update(kind + url).digest('hex') + '.json');
  try {
    await mkdir(cacheDir, { recursive: true });
    await writeFile(file, JSON.stringify({ at: Date.now(), url, body }));
  } catch {
    /* cache is best effort */
  }
}

export async function getJson<T = any>(url: string, headers: Record<string, string> = {}): Promise<T> {
  const hit = await cached(url, 'json');
  if (hit !== undefined) return hit as T;
  const res = await rawFetch(url, { headers: { accept: 'application/json', ...headers } });
  if (!res.ok) throw new HttpError(res.status, `${res.status} from ${new URL(url).host}`);
  const body = await res.json();
  await remember(url, 'json', body);
  return body as T;
}

export async function getText(url: string, headers: Record<string, string> = {}): Promise<string> {
  const hit = await cached(url, 'text');
  if (hit !== undefined) return hit as string;
  const res = await rawFetch(url, { headers });
  if (!res.ok) throw new HttpError(res.status, `${res.status} from ${new URL(url).host}`);
  const body = await res.text();
  await remember(url, 'text', body);
  return body;
}

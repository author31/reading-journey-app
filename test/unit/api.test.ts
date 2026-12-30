import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Session } from '../../shared/types.ts';
import { createApp } from '../../server/app.ts';
import { setCacheDir, setFetch } from '../../server/http.ts';
import { Store } from '../../server/store.ts';

process.env.RJA_ALLOW_PRIVATE_URLS = '1'; // the tests below never touch the network
setCacheDir(null);

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
let dir: string;
let server: Server;
let base: string;
let store: Store;

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'rja-test-'));
  store = new Store(dir);
  await store.init();
  setFetch(async (url) => {
    if (url.includes('export.arxiv.org')) return new Response(`<feed><entry><id>http://arxiv.org/abs/1706.03762v7</id><published>2017-06-12T00:00:00Z</published><title>Attention Is All You Need</title><author><name>Ashish Vaswani</name></author></entry></feed>`);
    if (url === 'https://arxiv.org/pdf/1706.03762') return new Response(PDF, { headers: { 'content-type': 'application/pdf' } });
    if (url === 'https://paywall.example/paper.pdf') return new Response('<html><title>Sign in</title><input type=password></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    if (url === 'https://forbidden.example/paper.pdf') return new Response('no', { status: 403 });
    return new Response('not found', { status: 404 });
  });
  server = createApp(store).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

async function call<T = Session>(method: string, url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: res.status === 204 ? (undefined as T) : await res.json() };
}

test('creates a session from an arXiv link and renders the PDF without saving it', async () => {
  const { status, body: s } = await call('POST', '/sessions', { source: 'https://arxiv.org/abs/1706.03762' });
  assert.equal(status, 201);
  const p = s.papers[s.rootPaperId];
  assert.equal(p.title, 'Attention Is All You Need');
  assert.equal(p.storage, 'remote');
  const pdf = await fetch(`${base}/sessions/${s.id}/papers/${p.id}/pdf`);
  assert.equal(pdf.status, 200);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  assert.ok(!existsSync(store.pdfPath(s.id, p.id)), 'remote PDFs are not written to disk');

  const saved = await call('POST', `/sessions/${s.id}/papers/${p.id}/save`);
  assert.equal(saved.body.papers[p.id].storage, 'saved');
  assert.ok(existsSync(store.pdfPath(s.id, p.id)));
  const unsaved = await call('DELETE', `/sessions/${s.id}/papers/${p.id}/save`);
  assert.equal(unsaved.body.papers[p.id].storage, 'remote');
  assert.ok(!existsSync(store.pdfPath(s.id, p.id)));
});

test('asks for an upload when the source needs a sign-in, and accepts the upload', async () => {
  const { body: s } = await call('POST', '/sessions', { source: 'https://paywall.example/paper.pdf' });
  const pid = s.rootPaperId;
  const res = await call<any>('GET', `/sessions/${s.id}/papers/${pid}/pdf`);
  assert.equal(res.status, 422);
  assert.equal(res.body.error, 'needs_upload');
  assert.equal(res.body.reason, 'auth');

  const { body: s2 } = await call('POST', '/sessions', { source: 'https://forbidden.example/paper.pdf' });
  const r2 = await call<any>('GET', `/sessions/${s2.id}/papers/${s2.rootPaperId}/pdf`);
  assert.equal(r2.body.reason, 'auth');

  const up = await fetch(`${base}/sessions/${s.id}/papers/${pid}/upload?name=paper.pdf`, { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: PDF });
  assert.equal(up.status, 200);
  assert.equal(((await up.json()) as Session).papers[pid].storage, 'uploaded');
  const pdf = await fetch(`${base}/sessions/${s.id}/papers/${pid}/pdf`);
  assert.equal(pdf.status, 200);

  const bad = await fetch(`${base}/sessions/${s.id}/papers/${pid}/upload`, { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: 'hello' });
  assert.equal(bad.status, 400);
});

test('notes live under highlights', async () => {
  const { body: s } = await call('POST', '/sessions', { source: '1706.03762' });
  const rects = [{ page: 2, x: 0.1, y: 0.2, w: 0.5, h: 0.02 }];
  const h1 = await call('POST', `/sessions/${s.id}/highlights`, { paperId: s.rootPaperId, rects, text: 'multi-head attention', color: 'green' });
  const hl = h1.body.highlights[0];
  assert.equal(hl.page, 2);
  assert.equal(hl.color, 'green');
  const n1 = await call('POST', `/sessions/${s.id}/highlights/${hl.id}/notes`, { text: 'Compare with additive attention.' });
  const note = n1.body.highlights[0].notes[0];
  const n2 = await call('PATCH', `/sessions/${s.id}/highlights/${hl.id}/notes/${note.id}`, { text: 'Compare with Bahdanau attention.' });
  assert.equal(n2.body.highlights[0].notes[0].text, 'Compare with Bahdanau attention.');
  assert.equal((await call('POST', `/sessions/${s.id}/highlights/${hl.id}/notes`, { text: '  ' })).status, 400);
  assert.equal((await call('POST', `/sessions/${s.id}/highlights`, { paperId: s.rootPaperId, rects: [], text: 'x' })).status, 400, 'a highlight needs an area');
  const del = await call('DELETE', `/sessions/${s.id}/highlights/${hl.id}`);
  assert.equal(del.body.highlights.length, 0, 'deleting a highlight removes its notes with it');
});

test('a hop adds the cited paper once and opens a new viewer each time', async () => {
  const { body: s } = await call('POST', '/sessions', { source: '1706.03762' });
  const target = { title: 'Layer Normalization', authors: ['Jimmy Lei Ba'], year: 2016, arxivId: '1607.06450', pdfUrl: 'https://arxiv.org/pdf/1607.06450', confidence: 0.98, via: 'arXiv id in the reference' };
  const hopBody = { fromPaperId: s.rootPaperId, fromViewerId: s.viewers[0].id, page: 3, anchorRects: [{ page: 3, x: 0.53, y: 0.67, w: 0.01, h: 0.01 }], marker: '[1]', context: 'followed by layer normalization [1].', referenceText: '[1] Ba et al. Layer normalization.', target };
  const a = await call('POST', `/sessions/${s.id}/hops`, hopBody);
  assert.equal(a.body.hops.length, 1);
  assert.equal(Object.keys(a.body.papers).length, 2);
  assert.equal(a.body.viewers.length, 2);
  const hop = a.body.hops[0];
  assert.equal(a.body.activeViewerId, hop.toViewerId);
  assert.equal(a.body.viewers.find((v) => v.id === hop.toViewerId)?.hopId, hop.id);
  assert.equal(hop.context, 'followed by layer normalization [1].');

  const b = await call('POST', `/sessions/${s.id}/hops`, { ...hopBody, page: 5 });
  assert.equal(Object.keys(b.body.papers).length, 2, 'the same cited paper is not added twice');
  assert.equal(b.body.hops.length, 2);

  // A hop to a paper with no PDF link waits for an upload.
  const c = await call('POST', `/sessions/${s.id}/hops`, { ...hopBody, target: { title: 'Long short-term memory', authors: [] } });
  const lstm = Object.values(c.body.papers).find((p) => p.title === 'Long short-term memory')!;
  assert.equal(lstm.storage, 'none');
  const pdf = await call<any>('GET', `/sessions/${s.id}/papers/${lstm.id}/pdf`);
  assert.equal(pdf.body.reason, 'no_url');
});

test('a paper can be added by hand without a hop, and only once', async () => {
  const { body: s } = await call('POST', '/sessions', { source: 'https://paywall.example/paper.pdf' });
  const add = (body: unknown, sid = s.id) => call<{ session: Session; paperId: string; existing: boolean; error?: string }>('POST', `/sessions/${sid}/papers`, body);
  const a = await add({ source: '1706.03762' });
  assert.equal(a.status, 201);
  assert.equal(a.body.session.papers[a.body.paperId].title, 'Attention Is All You Need');
  assert.equal(a.body.session.papers[a.body.paperId].storage, 'remote');
  assert.equal(a.body.session.hops.length, 0);
  assert.equal(a.body.session.viewers.length, 1, 'no viewer is opened');

  const again = await add({ source: 'https://arxiv.org/abs/1706.03762' });
  assert.equal(again.status, 200);
  assert.equal(again.body.existing, true);
  assert.equal(again.body.paperId, a.body.paperId);
  assert.equal((await add({ source: 'https://paywall.example/paper.pdf' })).body.paperId, s.rootPaperId, 'same PDF address');

  const up = await add({ upload: true, fileName: 'My draft.pdf' });
  assert.equal(up.body.session.papers[up.body.paperId].title, 'My draft');
  assert.equal(up.body.session.papers[up.body.paperId].storage, 'none');
  assert.equal(Object.keys(up.body.session.papers).length, 3);

  assert.equal((await add({ source: ' ' })).status, 400);
  assert.equal((await add({ source: '1706.03762' }, 'missing')).status, 404);
});

test('blocks proxying to private network addresses', async () => {
  delete process.env.RJA_ALLOW_PRIVATE_URLS;
  try {
    const { body: s } = await call('POST', '/sessions', { source: 'http://127.0.0.1:9/secret.pdf' });
    const res = await call<any>('GET', `/sessions/${s.id}/papers/${s.rootPaperId}/pdf`);
    assert.equal(res.status, 422);
    assert.match(res.body.detail, /private or local/);
  } finally {
    process.env.RJA_ALLOW_PRIVATE_URLS = '1';
  }
});

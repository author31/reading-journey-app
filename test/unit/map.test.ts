// Free notes and hand-drawn connections on the trace map.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Session } from '../../shared/types.ts';
import { createApp } from '../../server/app.ts';
import { setCacheDir, setFetch } from '../../server/http.ts';
import { Store } from '../../server/store.ts';

process.env.RJA_ALLOW_PRIVATE_URLS = '1';
setCacheDir(null);

let dir: string;
let server: Server;
let base: string;
let store: Store;

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'rja-map-test-'));
  store = new Store(dir);
  await store.init();
  setFetch(async () => new Response('not found', { status: 404 })); // no network in these tests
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

/** A session with two papers joined by one hop. */
async function twoPaperSession() {
  const { body: s } = await call('POST', '/sessions', { source: 'https://example.org/a.pdf', title: 'Map test' });
  const hop = await call('POST', `/sessions/${s.id}/hops`, {
    fromPaperId: s.rootPaperId,
    page: 1,
    anchorRects: [],
    context: 'as shown in [2].',
    referenceText: '[2] Another paper.',
    target: { title: 'Another paper', authors: [] },
  });
  const other = Object.keys(hop.body.papers).find((id) => id !== s.rootPaperId)!;
  return { sid: s.id, root: s.rootPaperId, other };
}

test('map notes can be added, edited, moved and deleted, and are saved with the session', async () => {
  const { sid, root, other } = await twoPaperSession();
  const add = await call('POST', `/sessions/${sid}/map/notes`, { text: 'Read these two together', anchorPaperId: root, dx: 40, dy: 260.6 });
  assert.equal(add.status, 200);
  const note = add.body.mapNotes![0];
  assert.equal(note.text, 'Read these two together');
  assert.equal(note.color, 'yellow', 'yellow by default');
  assert.equal(note.anchorPaperId, root);
  assert.deepEqual([note.dx, note.dy], [40, 261]);

  const empty = await call('POST', `/sessions/${sid}/map/notes`, { dx: 10, dy: 10 });
  assert.equal(empty.body.mapNotes!.length, 2, 'an empty note is allowed, so it can be written after placing it');
  assert.equal(empty.body.mapNotes![1].anchorPaperId, undefined);

  const edit = await call('PATCH', `/sessions/${sid}/map/notes/${note.id}`, { text: 'Same benchmark, different result', color: 'pink' });
  const edited = edit.body.mapNotes!.find((n) => n.id === note.id)!;
  assert.equal(edited.text, 'Same benchmark, different result');
  assert.equal(edited.color, 'pink');
  assert.ok(edited.updatedAt);

  const moved = await call('PATCH', `/sessions/${sid}/map/notes/${note.id}`, { anchorPaperId: other, dx: -250, dy: 0 });
  const m = moved.body.mapNotes!.find((n) => n.id === note.id)!;
  assert.deepEqual([m.anchorPaperId, m.dx, m.dy], [other, -250, 0]);
  const free = await call('PATCH', `/sessions/${sid}/map/notes/${note.id}`, { anchorPaperId: null, dx: 5, dy: 6 });
  assert.equal(free.body.mapNotes!.find((n) => n.id === note.id)!.anchorPaperId, undefined);

  // Saved on disk, so it comes back after a reload.
  const reloaded = await call('GET', `/sessions/${sid}`);
  assert.equal(reloaded.body.mapNotes!.find((n) => n.id === note.id)!.text, 'Same benchmark, different result');
  const list = await call<any[]>('GET', '/sessions');
  assert.equal(list.body.find((x) => x.id === sid).mapNoteCount, 2);

  assert.equal((await call('PATCH', `/sessions/${sid}/map/notes/${note.id}`, { color: 'orange' })).status, 400);
  assert.equal((await call('PATCH', `/sessions/${sid}/map/notes/${note.id}`, { anchorPaperId: 'not-a-paper-id' })).status, 404);
  assert.equal((await call('PATCH', `/sessions/${sid}/map/notes/no-such-note-id`, { text: 'x' })).status, 404);

  const del = await call('DELETE', `/sessions/${sid}/map/notes/${note.id}`);
  assert.equal(del.body.mapNotes!.length, 1);
  assert.equal((await call('DELETE', `/sessions/${sid}/map/notes/${note.id}`)).status, 404);
});

test('connections join papers and notes, carry an optional label, and can be reversed and deleted', async () => {
  const { sid, root, other } = await twoPaperSession();
  const { body: s1 } = await call('POST', `/sessions/${sid}/map/notes`, { text: 'Idea', anchorPaperId: root, dx: 0, dy: 200 });
  const note = s1.mapNotes![0];

  const a = await call('POST', `/sessions/${sid}/map/links`, { from: { kind: 'note', id: note.id }, to: { kind: 'paper', id: other }, label: '  tests this  ' });
  assert.equal(a.status, 200);
  const link = a.body.mapLinks![0];
  assert.deepEqual(link.from, { kind: 'note', id: note.id });
  assert.deepEqual(link.to, { kind: 'paper', id: other });
  assert.equal(link.label, 'tests this');

  const paperToPaper = await call('POST', `/sessions/${sid}/map/links`, { from: { kind: 'paper', id: other }, to: { kind: 'paper', id: root } });
  assert.equal(paperToPaper.body.mapLinks!.length, 2, 'papers can be connected by hand too, also against the hop direction');
  assert.equal(paperToPaper.body.mapLinks![1].label, undefined);

  assert.equal((await call('POST', `/sessions/${sid}/map/links`, { from: { kind: 'note', id: note.id }, to: { kind: 'paper', id: other } })).status, 409, 'no duplicate connections');
  assert.equal((await call('POST', `/sessions/${sid}/map/links`, { from: { kind: 'paper', id: root }, to: { kind: 'paper', id: root } })).status, 400, 'no connection to itself');
  assert.equal((await call('POST', `/sessions/${sid}/map/links`, { from: { kind: 'note', id: 'no-such-note-id' }, to: { kind: 'paper', id: root } })).status, 404);
  assert.equal((await call('POST', `/sessions/${sid}/map/links`, { from: { kind: 'hop', id: root }, to: { kind: 'paper', id: other } })).status, 400);

  const relabel = await call('PATCH', `/sessions/${sid}/map/links/${link.id}`, { label: 'contradicts' });
  assert.equal(relabel.body.mapLinks!.find((l) => l.id === link.id)!.label, 'contradicts');
  const cleared = await call('PATCH', `/sessions/${sid}/map/links/${link.id}`, { label: '   ' });
  assert.equal(cleared.body.mapLinks!.find((l) => l.id === link.id)!.label, undefined, 'an empty label removes it');

  const rev = await call('PATCH', `/sessions/${sid}/map/links/${link.id}`, { reverse: true });
  const r = rev.body.mapLinks!.find((l) => l.id === link.id)!;
  assert.deepEqual([r.from, r.to], [{ kind: 'paper', id: other }, { kind: 'note', id: note.id }]);
  const p2p = paperToPaper.body.mapLinks![1];
  assert.equal((await call('POST', `/sessions/${sid}/map/links`, { from: { kind: 'paper', id: root }, to: { kind: 'paper', id: other } })).status, 200);
  assert.equal((await call('PATCH', `/sessions/${sid}/map/links/${p2p.id}`, { reverse: true })).status, 409, 'reversing onto an existing connection is refused');

  const del = await call('DELETE', `/sessions/${sid}/map/links/${p2p.id}`);
  assert.equal(del.body.mapLinks!.length, 2);
  assert.equal((await call('DELETE', `/sessions/${sid}/map/links/${p2p.id}`)).status, 404);

  // Deleting a note takes its connections with it; paper-to-paper ones stay.
  const gone = await call('DELETE', `/sessions/${sid}/map/notes/${note.id}`);
  assert.equal(gone.body.mapLinks!.length, 1);
  assert.deepEqual(gone.body.mapLinks![0].from, { kind: 'paper', id: root });
});

test('sessions saved before map notes existed still load and accept map notes', async () => {
  const { sid, root } = await twoPaperSession();
  const file = path.join(store.sessionsDir, `${sid}.json`);
  const old = JSON.parse(await readFile(file, 'utf8'));
  delete old.mapNotes;
  delete old.mapLinks;
  await writeFile(file, JSON.stringify(old));
  const list = await call<any[]>('GET', '/sessions');
  assert.equal(list.body.find((x) => x.id === sid).mapNoteCount, 0);
  const add = await call('POST', `/sessions/${sid}/map/notes`, { text: 'first', anchorPaperId: root, dx: 1, dy: 2 });
  assert.equal(add.body.mapNotes!.length, 1);
  const link = await call('POST', `/sessions/${sid}/map/links`, { from: { kind: 'note', id: add.body.mapNotes![0].id }, to: { kind: 'paper', id: root } });
  assert.equal(link.body.mapLinks!.length, 1);
});

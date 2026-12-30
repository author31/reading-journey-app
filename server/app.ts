import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Candidate, Highlight, HighlightColor, Hop, MapEndpoint, MapLink, MapNote, Paper, PageRect, PaperRef, PdfError, Session, Viewer } from '../shared/types.ts';
import { fetchRemotePdf, PdfFetchError } from './fetchPdf.ts';
import { resolveReference } from './resolve.ts';
import { describeSource } from './sources.ts';
import { newId, now, Store } from './store.ts';

const COLORS: HighlightColor[] = ['yellow', 'green', 'blue', 'pink', 'purple'];

function paperFromRef(ref: PaperRef | undefined, storage: Paper['storage']): Paper {
  return {
    id: newId(),
    title: ref?.title ?? '',
    authors: ref?.authors ?? [],
    year: ref?.year,
    venue: ref?.venue,
    arxivId: ref?.arxivId,
    doi: ref?.doi,
    landingUrl: ref?.landingUrl,
    pdfUrl: ref?.pdfUrl,
    storage,
    addedAt: now(),
  };
}

function sameWork(p: Paper, ref: PaperRef) {
  if (p.arxivId && ref.arxivId) return p.arxivId.toLowerCase() === ref.arxivId.toLowerCase();
  if (p.doi && ref.doi) return p.doi.toLowerCase() === ref.doi.toLowerCase();
  return !!p.title && !!ref.title && p.title.toLowerCase().replace(/\W+/g, '') === ref.title.toLowerCase().replace(/\W+/g, '');
}

const str = (v: unknown, max = 20000) => (typeof v === 'string' ? v.slice(0, max) : '');

function cleanRects(v: unknown): PageRect[] {
  if (!Array.isArray(v)) return [];
  return v
    .slice(0, 200)
    .map((r: any) => ({ page: Math.max(1, Math.floor(Number(r.page) || 1)), x: +r.x || 0, y: +r.y || 0, w: +r.w || 0, h: +r.h || 0 }))
    .filter((r) => r.w > 0 && r.h > 0);
}

/** A finite map coordinate, clamped so a bad request cannot store absurd numbers. */
function coord(v: unknown): number | undefined {
  const n = Number(v);
  return typeof v !== 'boolean' && v !== null && v !== '' && Number.isFinite(n) ? Math.max(-100000, Math.min(100000, Math.round(n))) : undefined;
}

const MAP_NOTE_MAX = 5000;
const MAP_LABEL_MAX = 200;

function endpointExists(s: Session, e: MapEndpoint) {
  return e.kind === 'paper' ? !!s.papers[e.id] : (s.mapNotes ?? []).some((n) => n.id === e.id);
}

function cleanEndpoint(v: any): MapEndpoint | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const kind = v.kind === 'paper' || v.kind === 'note' ? v.kind : undefined;
  const id = str(v.id, 64);
  return kind && id ? { kind, id } : undefined;
}

const sameEndpoint = (a: MapEndpoint, b: MapEndpoint) => a.kind === b.kind && a.id === b.id;

type Handler = (req: Request, res: Response) => Promise<unknown>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

export function createApp(store: Store, opts: { staticDir?: string } = {}) {
  const app = express();
  app.disable('x-powered-by');
  const api = express.Router();
  api.use(express.json({ limit: '2mb' }));

  const load = async (req: Request, res: Response): Promise<Session | undefined> => {
    const s = await store.get(String(req.params.sid)).catch(() => undefined);
    if (!s) res.status(404).json({ error: 'Session not found' });
    return s;
  };
  const mutate = async (req: Request, res: Response, fn: (s: Session) => void | Promise<void>) => {
    let failed: { status: number; error: string } | undefined;
    const s = await store.update(String(req.params.sid), async (sess) => {
      try {
        await fn(sess);
      } catch (e: any) {
        failed = { status: e.status ?? 400, error: e.message };
        throw e;
      }
    }).catch((e) => {
      if (!failed) throw e;
      return undefined;
    });
    if (failed) return res.status(failed.status).json({ error: failed.error });
    if (!s) return res.status(404).json({ error: 'Session not found' });
    return res.json(s);
  };
  const notFound = (what: string) => Object.assign(new Error(`${what} not found`), { status: 404 });

  // ----- sessions -----
  api.get('/sessions', wrap(async (_req, res) => res.json(await store.list())));

  api.post(
    '/sessions',
    wrap(async (req, res) => {
      const source = str(req.body?.source, 2000).trim();
      const upload = !!req.body?.upload;
      if (!source && !upload) return res.status(400).json({ error: 'Give a paper link or upload a PDF.' });
      const ref = source ? await describeSource(source) : undefined;
      if (source && !ref) return res.status(400).json({ error: 'That link does not look like a paper link or a PDF address.' });
      const paper = paperFromRef(ref, upload ? 'none' : 'remote');
      if (upload) paper.fileName = str(req.body?.fileName, 300) || undefined;
      if (upload && !paper.title) paper.title = (paper.fileName ?? '').replace(/\.pdf$/i, '');
      const viewer: Viewer = { id: newId(), paperId: paper.id, openedAt: now() };
      const s: Session = {
        id: newId(),
        title: str(req.body?.title, 300).trim() || paper.title || 'Reading session',
        createdAt: now(),
        updatedAt: now(),
        rootPaperId: paper.id,
        papers: { [paper.id]: paper },
        highlights: [],
        hops: [],
        viewers: [viewer],
        activeViewerId: viewer.id,
      };
      await store.create(s);
      res.status(201).json(s);
    }),
  );

  api.get('/sessions/:sid', wrap(async (req, res) => {
    const s = await load(req, res);
    if (s) res.json(s);
  }));

  api.patch('/sessions/:sid', wrap((req, res) =>
    mutate(req, res, (s) => {
      if (typeof req.body?.title === 'string' && req.body.title.trim()) s.title = str(req.body.title, 300).trim();
      if (typeof req.body?.activeViewerId === 'string' && s.viewers.some((v) => v.id === req.body.activeViewerId)) s.activeViewerId = req.body.activeViewerId;
    }),
  ));

  api.delete('/sessions/:sid', wrap(async (req, res) => {
    await store.remove(String(req.params.sid));
    res.status(204).end();
  }));

  // ----- papers -----
  /** Add a paper by hand, with no citation hop. A paper already in the session is returned instead of added twice. */
  api.post('/sessions/:sid/papers', wrap(async (req, res) => {
    const source = str(req.body?.source, 2000).trim();
    const upload = !!req.body?.upload;
    if (!source && !upload) return res.status(400).json({ error: 'Give a paper link or upload a PDF.' });
    if (!(await load(req, res))) return;
    // Looked up before the session is locked, so a slow service does not hold up other changes.
    const ref = upload ? undefined : await describeSource(source);
    if (!upload && !ref) return res.status(400).json({ error: 'That link does not look like a paper link or a PDF address.' });
    let paperId = '';
    let existing = false;
    const s = await store.update(String(req.params.sid), (sess) => {
      const known = ref && Object.values(sess.papers).find((p) => sameWork(p, ref) || (!!p.pdfUrl && p.pdfUrl === ref.pdfUrl));
      if (known) {
        paperId = known.id;
        existing = true;
        return;
      }
      const paper = paperFromRef(ref, ref?.pdfUrl ? 'remote' : 'none');
      if (upload) {
        paper.fileName = str(req.body?.fileName, 300) || undefined;
        paper.title = (paper.fileName ?? '').replace(/\.pdf$/i, '');
      }
      sess.papers[paper.id] = paper;
      paperId = paper.id;
    });
    if (!s) return res.status(404).json({ error: 'Session not found' });
    res.status(existing ? 200 : 201).json({ session: s, paperId, existing });
  }));

  api.patch('/sessions/:sid/papers/:pid', wrap((req, res) =>
    mutate(req, res, async (s) => {
      const p = s.papers[String(req.params.pid)];
      if (!p) throw notFound('Paper');
      const b = req.body ?? {};
      if (typeof b.title === 'string') p.title = str(b.title, 500);
      if (Array.isArray(b.authors)) p.authors = b.authors.slice(0, 100).map((a: unknown) => str(a, 200));
      if (typeof b.source === 'string' && b.source.trim()) {
        // The user gave another link for this paper.
        const ref = await describeSource(b.source);
        if (!ref?.pdfUrl) throw Object.assign(new Error('That link does not look like a paper link or a PDF address.'), { status: 400 });
        p.pdfUrl = ref.pdfUrl;
        p.landingUrl = ref.landingUrl ?? p.landingUrl;
        p.arxivId = p.arxivId ?? ref.arxivId;
        p.doi = p.doi ?? ref.doi;
        if (!p.title) p.title = ref.title;
        if (p.storage === 'none') p.storage = 'remote';
      }
    }),
  ));

  /** The PDF bytes: the saved/uploaded copy if there is one, otherwise fetched live from the source. */
  api.get('/sessions/:sid/papers/:pid/pdf', wrap(async (req, res) => {
    const s = await load(req, res);
    if (!s) return;
    const p = s.papers[String(req.params.pid)];
    if (!p) return res.status(404).json({ error: 'Paper not found' });
    const local = store.pdfPath(s.id, p.id);
    if ((p.storage === 'saved' || p.storage === 'uploaded') && existsSync(local)) {
      res.type('application/pdf');
      return res.send(await readFile(local));
    }
    const problem = (reason: PdfError['reason'], detail: string) =>
      res.status(422).json({ error: 'needs_upload', reason, detail, landingUrl: p.landingUrl } satisfies PdfError);
    if (!p.pdfUrl) return problem('no_url', 'There is no PDF link for this paper yet.');
    try {
      const buf = await fetchRemotePdf(p.pdfUrl);
      res.type('application/pdf').set('cache-control', 'no-store');
      res.send(buf);
    } catch (e) {
      if (e instanceof PdfFetchError) return problem(e.reason, e.message);
      throw e;
    }
  }));

  api.post('/sessions/:sid/papers/:pid/save', wrap((req, res) =>
    mutate(req, res, async (s) => {
      const p = s.papers[String(req.params.pid)];
      if (!p) throw notFound('Paper');
      if (p.storage === 'saved' || p.storage === 'uploaded') return;
      if (!p.pdfUrl) throw Object.assign(new Error('No PDF link to save from.'), { status: 400 });
      const buf = await fetchRemotePdf(p.pdfUrl).catch((e) => {
        throw Object.assign(new Error(e.message), { status: 422 });
      });
      const file = store.pdfPath(s.id, p.id);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, buf);
      p.storage = 'saved';
    }),
  ));

  api.delete('/sessions/:sid/papers/:pid/save', wrap((req, res) =>
    mutate(req, res, async (s) => {
      const p = s.papers[String(req.params.pid)];
      if (!p) throw notFound('Paper');
      if (p.storage !== 'saved') throw Object.assign(new Error('Only a saved copy of a web PDF can be removed here.'), { status: 400 });
      await rm(store.pdfPath(s.id, p.id), { force: true });
      p.storage = 'remote';
    }),
  ));

  api.post(
    '/sessions/:sid/papers/:pid/upload',
    express.raw({ type: ['application/pdf', 'application/octet-stream'], limit: '150mb' }),
    wrap((req, res) =>
      mutate(req, res, async (s) => {
        const p = s.papers[String(req.params.pid)];
        if (!p) throw notFound('Paper');
        const buf = req.body as Buffer;
        if (!Buffer.isBuffer(buf) || !buf.subarray(0, 1024).toString('latin1').includes('%PDF-')) throw Object.assign(new Error('That file is not a PDF.'), { status: 400 });
        const file = store.pdfPath(s.id, p.id);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, buf);
        p.storage = 'uploaded';
        const name = str(req.query.name, 300);
        if (name) p.fileName = name;
        if (!p.title && name) p.title = name.replace(/\.pdf$/i, '');
      }),
    ),
  );

  // ----- viewers -----
  api.post('/sessions/:sid/viewers', wrap((req, res) =>
    mutate(req, res, (s) => {
      const paperId = str(req.body?.paperId, 64);
      if (!s.papers[paperId]) throw notFound('Paper');
      const v: Viewer = { id: newId(), paperId, openedAt: now(), hopId: str(req.body?.hopId, 64) || undefined };
      s.viewers.push(v);
      s.activeViewerId = v.id;
    }),
  ));

  api.patch('/sessions/:sid/viewers/:vid', wrap((req, res) =>
    mutate(req, res, (s) => {
      const v = s.viewers.find((x) => x.id === req.params.vid);
      if (!v) throw notFound('Viewer');
      if (Number.isFinite(req.body?.lastPage)) v.lastPage = Math.max(1, Math.floor(req.body.lastPage));
      if (Number.isFinite(req.body?.lastScroll)) v.lastScroll = Math.max(0, Number(req.body.lastScroll));
    }),
  ));

  api.delete('/sessions/:sid/viewers/:vid', wrap((req, res) =>
    mutate(req, res, (s) => {
      if (s.viewers.length <= 1) throw Object.assign(new Error('A session keeps at least one viewer open.'), { status: 400 });
      const i = s.viewers.findIndex((x) => x.id === req.params.vid);
      if (i < 0) throw notFound('Viewer');
      s.viewers.splice(i, 1);
      if (s.activeViewerId === req.params.vid) s.activeViewerId = s.viewers[Math.max(0, i - 1)].id;
    }),
  ));

  // ----- highlights and notes -----
  api.post('/sessions/:sid/highlights', wrap((req, res) =>
    mutate(req, res, (s) => {
      const b = req.body ?? {};
      const paperId = str(b.paperId, 64);
      if (!s.papers[paperId]) throw notFound('Paper');
      const rects = cleanRects(b.rects);
      if (!rects.length) throw new Error('A highlight needs at least one area on the page.');
      const h: Highlight = {
        id: newId(),
        paperId,
        page: rects[0].page,
        rects,
        text: str(b.text, 5000),
        color: COLORS.includes(b.color) ? b.color : 'yellow',
        createdAt: now(),
        notes: [],
      };
      if (str(b.note).trim()) h.notes.push({ id: newId(), text: str(b.note).trim(), createdAt: now() });
      s.highlights.push(h);
    }),
  ));

  const findHl = (s: Session, id: unknown) => {
    const h = s.highlights.find((x) => x.id === id);
    if (!h) throw notFound('Highlight');
    return h;
  };

  api.patch('/sessions/:sid/highlights/:hid', wrap((req, res) =>
    mutate(req, res, (s) => {
      const h = findHl(s, req.params.hid);
      if (COLORS.includes(req.body?.color)) h.color = req.body.color;
    }),
  ));

  api.delete('/sessions/:sid/highlights/:hid', wrap((req, res) =>
    mutate(req, res, (s) => {
      findHl(s, req.params.hid);
      s.highlights = s.highlights.filter((x) => x.id !== req.params.hid);
    }),
  ));

  api.post('/sessions/:sid/highlights/:hid/notes', wrap((req, res) =>
    mutate(req, res, (s) => {
      const h = findHl(s, req.params.hid);
      const text = str(req.body?.text).trim();
      if (!text) throw new Error('A note needs some text.');
      h.notes.push({ id: newId(), text, createdAt: now() });
    }),
  ));

  api.patch('/sessions/:sid/highlights/:hid/notes/:nid', wrap((req, res) =>
    mutate(req, res, (s) => {
      const h = findHl(s, req.params.hid);
      const n = h.notes.find((x) => x.id === req.params.nid);
      if (!n) throw notFound('Note');
      const text = str(req.body?.text).trim();
      if (!text) throw new Error('A note needs some text.');
      n.text = text;
      n.updatedAt = now();
    }),
  ));

  api.delete('/sessions/:sid/highlights/:hid/notes/:nid', wrap((req, res) =>
    mutate(req, res, (s) => {
      const h = findHl(s, req.params.hid);
      h.notes = h.notes.filter((x) => x.id !== req.params.nid);
    }),
  ));

  // ----- citations -----
  api.post('/resolve', wrap(async (req, res) => {
    const b = req.body ?? {};
    res.json(
      await resolveReference({
        referenceText: str(b.referenceText, 3000),
        marker: str(b.marker, 200),
        query: str(b.query, 500),
        source: b.source && typeof b.source === 'object' ? { arxivId: str(b.source.arxivId, 64) || undefined, doi: str(b.source.doi, 200) || undefined, title: str(b.source.title, 500) || undefined } : undefined,
      }),
    );
  }));

  /** Record a hop: find or add the cited paper, then open a new viewer on it. */
  api.post('/sessions/:sid/hops', wrap((req, res) =>
    mutate(req, res, async (s) => {
      const b = req.body ?? {};
      const fromPaperId = str(b.fromPaperId, 64);
      if (!s.papers[fromPaperId]) throw notFound('Citing paper');
      let target: Paper | undefined;
      if (typeof b.toPaperId === 'string' && s.papers[b.toPaperId]) target = s.papers[b.toPaperId];
      const cand = b.target as Partial<Candidate> | undefined;
      let resolvedVia = str(cand?.via, 200) || undefined;
      if (!target) {
        let ref: PaperRef | undefined;
        if (cand && (cand.title || cand.arxivId || cand.doi || cand.pdfUrl)) {
          ref = {
            title: str(cand.title, 500),
            authors: Array.isArray(cand.authors) ? cand.authors.slice(0, 100).map((a) => str(a, 200)) : [],
            year: Number.isFinite(cand.year) ? Number(cand.year) : undefined,
            venue: str(cand.venue, 300) || undefined,
            arxivId: str(cand.arxivId, 64) || undefined,
            doi: str(cand.doi, 200) || undefined,
            landingUrl: str(cand.landingUrl, 2000) || undefined,
            pdfUrl: str(cand.pdfUrl, 2000) || undefined,
          };
        } else if (str(b.source).trim()) {
          ref = await describeSource(str(b.source, 2000));
          resolvedVia = 'link you entered';
        }
        if (!ref) throw new Error('Pick the cited paper or give its link.');
        target = Object.values(s.papers).find((p) => sameWork(p, ref!));
        if (!target) {
          target = paperFromRef(ref, ref.pdfUrl ? 'remote' : 'none');
          if (!target.title) target.title = str(b.referenceText, 200) || 'Cited paper';
          s.papers[target.id] = target;
        }
      }
      const viewer: Viewer = { id: newId(), paperId: target.id, openedAt: now() };
      const hop: Hop = {
        id: newId(),
        fromPaperId,
        toPaperId: target.id,
        fromViewerId: str(b.fromViewerId, 64) || undefined,
        toViewerId: viewer.id,
        page: Math.max(1, Math.floor(Number(b.page) || 1)),
        anchorRects: cleanRects(b.anchorRects),
        marker: str(b.marker, 200) || undefined,
        context: str(b.context, 4000),
        referenceText: str(b.referenceText, 4000),
        resolvedVia,
        createdAt: now(),
      };
      viewer.hopId = hop.id;
      s.hops.push(hop);
      s.viewers.push(viewer);
      s.activeViewerId = viewer.id;
    }),
  ));

  api.delete('/sessions/:sid/hops/:hopId', wrap((req, res) =>
    mutate(req, res, (s) => {
      if (!s.hops.some((h) => h.id === req.params.hopId)) throw notFound('Hop');
      s.hops = s.hops.filter((h) => h.id !== req.params.hopId);
      for (const v of s.viewers) if (v.hopId === req.params.hopId) delete v.hopId;
    }),
  ));

  // ----- trace map: free notes and drawn connections -----
  const findMapNote = (s: Session, id: unknown): MapNote => {
    const n = (s.mapNotes ?? []).find((x) => x.id === id);
    if (!n) throw notFound('Map note');
    return n;
  };
  const findMapLink = (s: Session, id: unknown): MapLink => {
    const l = (s.mapLinks ?? []).find((x) => x.id === id);
    if (!l) throw notFound('Connection');
    return l;
  };
  const setAnchor = (s: Session, n: MapNote, v: unknown) => {
    if (v === null || v === '') delete n.anchorPaperId;
    else if (typeof v === 'string') {
      if (!s.papers[v]) throw notFound('Paper');
      n.anchorPaperId = v;
    }
  };

  api.post('/sessions/:sid/map/notes', wrap((req, res) =>
    mutate(req, res, (s) => {
      const b = req.body ?? {};
      const note: MapNote = {
        id: newId(),
        text: str(b.text, MAP_NOTE_MAX),
        color: COLORS.includes(b.color) ? b.color : 'yellow',
        dx: coord(b.dx) ?? 0,
        dy: coord(b.dy) ?? 0,
        createdAt: now(),
      };
      setAnchor(s, note, b.anchorPaperId);
      (s.mapNotes ??= []).push(note);
    }),
  ));

  api.patch('/sessions/:sid/map/notes/:nid', wrap((req, res) =>
    mutate(req, res, (s) => {
      const b = req.body ?? {};
      const n = findMapNote(s, req.params.nid);
      if (typeof b.text === 'string') n.text = str(b.text, MAP_NOTE_MAX);
      if (b.color !== undefined) {
        if (!COLORS.includes(b.color)) throw new Error('Unknown colour.');
        n.color = b.color;
      }
      if ('anchorPaperId' in b) setAnchor(s, n, b.anchorPaperId);
      const dx = coord(b.dx);
      const dy = coord(b.dy);
      if (dx !== undefined) n.dx = dx;
      if (dy !== undefined) n.dy = dy;
      n.updatedAt = now();
    }),
  ));

  api.delete('/sessions/:sid/map/notes/:nid', wrap((req, res) =>
    mutate(req, res, (s) => {
      const n = findMapNote(s, req.params.nid);
      s.mapNotes = (s.mapNotes ?? []).filter((x) => x !== n);
      // A connection cannot point at nothing, so the note's connections go with it.
      s.mapLinks = (s.mapLinks ?? []).filter((l) => !(l.from.kind === 'note' && l.from.id === n.id) && !(l.to.kind === 'note' && l.to.id === n.id));
    }),
  ));

  api.post('/sessions/:sid/map/links', wrap((req, res) =>
    mutate(req, res, (s) => {
      const b = req.body ?? {};
      const from = cleanEndpoint(b.from);
      const to = cleanEndpoint(b.to);
      if (!from || !to) throw new Error('A connection needs two items on the map.');
      if (sameEndpoint(from, to)) throw new Error('Connect two different items.');
      if (!endpointExists(s, from) || !endpointExists(s, to)) throw notFound('Map item');
      if ((s.mapLinks ?? []).some((l) => sameEndpoint(l.from, from) && sameEndpoint(l.to, to))) {
        throw Object.assign(new Error('These two items are already connected.'), { status: 409 });
      }
      const link: MapLink = { id: newId(), from, to, createdAt: now() };
      const label = str(b.label, MAP_LABEL_MAX).trim();
      if (label) link.label = label;
      (s.mapLinks ??= []).push(link);
    }),
  ));

  api.patch('/sessions/:sid/map/links/:lid', wrap((req, res) =>
    mutate(req, res, (s) => {
      const b = req.body ?? {};
      const l = findMapLink(s, req.params.lid);
      if (typeof b.label === 'string') {
        const label = str(b.label, MAP_LABEL_MAX).trim();
        if (label) l.label = label;
        else delete l.label;
      }
      if (b.reverse === true) {
        if ((s.mapLinks ?? []).some((x) => x !== l && sameEndpoint(x.from, l.to) && sameEndpoint(x.to, l.from))) {
          throw Object.assign(new Error('A connection in the other direction already exists.'), { status: 409 });
        }
        [l.from, l.to] = [l.to, l.from];
      }
      l.updatedAt = now();
    }),
  ));

  api.delete('/sessions/:sid/map/links/:lid', wrap((req, res) =>
    mutate(req, res, (s) => {
      const l = findMapLink(s, req.params.lid);
      s.mapLinks = (s.mapLinks ?? []).filter((x) => x !== l);
    }),
  ));

  app.use('/api', api);
  // Fonts, CMaps and decoders that PDF.js loads for some PDFs.
  const pdfjsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', 'pdfjs-dist');
  for (const sub of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) app.use(`/pdfjs-assets/${sub}`, express.static(path.join(pdfjsDir, sub), { maxAge: '7d' }));
  app.use('/api', (_req: Request, res: Response) => res.status(404).json({ error: 'Not found' }));

  if (opts.staticDir && existsSync(opts.staticDir)) {
    app.use(express.static(opts.staticDir, { index: 'index.html' }));
    app.get(/^(?!\/api).*/, (_req: Request, res: Response) => res.sendFile(path.join(opts.staticDir!, 'index.html')));
  }

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    if (res.headersSent) return;
    res.status(err.status && err.status < 600 ? err.status : 500).json({ error: err.expose || err.status ? err.message : 'Something went wrong on the server.' });
  });
  return app;
}

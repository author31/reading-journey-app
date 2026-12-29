// Sessions are stored as one JSON file each under DATA_DIR/sessions.
// PDFs are written to DATA_DIR/pdfs only when the user saves or uploads them.

import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Session, SessionSummary } from '../shared/types.ts';

export class Store {
  dir: string;
  private locks = new Map<string, Promise<unknown>>();

  constructor(dir: string) {
    this.dir = dir;
  }

  get sessionsDir() {
    return path.join(this.dir, 'sessions');
  }
  get pdfDir() {
    return path.join(this.dir, 'pdfs');
  }
  get cacheDir() {
    return path.join(this.dir, 'cache');
  }

  async init() {
    await mkdir(this.sessionsDir, { recursive: true });
    await mkdir(this.pdfDir, { recursive: true });
  }

  private file(id: string) {
    if (!/^[a-z0-9-]{8,64}$/i.test(id)) throw new Error('bad id');
    return path.join(this.sessionsDir, `${id}.json`);
  }

  pdfPath(sessionId: string, paperId: string) {
    if (!/^[a-z0-9-]{8,64}$/i.test(sessionId) || !/^[a-z0-9-]{8,64}$/i.test(paperId)) throw new Error('bad id');
    return path.join(this.pdfDir, sessionId, `${paperId}.pdf`);
  }

  async list(): Promise<SessionSummary[]> {
    const names = (await readdir(this.sessionsDir)).filter((n) => n.endsWith('.json'));
    const out: SessionSummary[] = [];
    for (const n of names) {
      try {
        const s: Session = JSON.parse(await readFile(path.join(this.sessionsDir, n), 'utf8'));
        out.push({
          id: s.id,
          title: s.title,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
          paperCount: Object.keys(s.papers).length,
          hopCount: s.hops.length,
          noteCount: s.highlights.reduce((k, h) => k + h.notes.length, 0),
          mapNoteCount: s.mapNotes?.length ?? 0,
          rootTitle: s.papers[s.rootPaperId]?.title ?? '',
        });
      } catch {
        /* skip unreadable files */
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(id: string): Promise<Session | undefined> {
    try {
      return JSON.parse(await readFile(this.file(id), 'utf8'));
    } catch {
      return undefined;
    }
  }

  private async write(s: Session) {
    const f = this.file(s.id);
    const tmp = `${f}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(s, null, 2));
    await rename(tmp, f);
  }

  async create(s: Session) {
    await this.write(s);
    return s;
  }

  /** Serialised read-modify-write so quick edits from the UI never overwrite each other. */
  async update(id: string, fn: (s: Session) => void | Promise<void>): Promise<Session | undefined> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const next = prev.then(async () => {
      const s = await this.get(id);
      if (!s) return undefined;
      await fn(s);
      s.updatedAt = new Date().toISOString();
      await this.write(s);
      return s;
    });
    this.locks.set(id, next.catch(() => undefined));
    return next;
  }

  async remove(id: string) {
    await rm(this.file(id), { force: true });
    await rm(path.join(this.pdfDir, id), { recursive: true, force: true });
  }
}

export const newId = () => randomUUID();
export const now = () => new Date().toISOString();

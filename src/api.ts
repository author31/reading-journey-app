import type { Candidate, HighlightColor, MapEndpoint, PageRect, PdfError, ResolveResponse, Session, SessionSummary } from '../shared/types';

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${url}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error === 'needs_upload' ? data.detail : data.error || `Request failed (${res.status})`);
  return data as T;
}

export const api = {
  listSessions: () => call<SessionSummary[]>('GET', '/sessions'),
  createSession: (b: { title?: string; source?: string; upload?: boolean; fileName?: string }) => call<Session>('POST', '/sessions', b),
  getSession: (id: string) => call<Session>('GET', `/sessions/${id}`),
  patchSession: (id: string, b: { title?: string; activeViewerId?: string }) => call<Session>('PATCH', `/sessions/${id}`, b),
  deleteSession: (id: string) => call<void>('DELETE', `/sessions/${id}`),

  /** Add a paper to the session without following a citation. */
  addPaper: (sid: string, b: { source?: string; upload?: boolean; fileName?: string }) => call<{ session: Session; paperId: string; existing: boolean }>('POST', `/sessions/${sid}/papers`, b),
  patchPaper: (sid: string, pid: string, b: { title?: string; source?: string }) => call<Session>('PATCH', `/sessions/${sid}/papers/${pid}`, b),
  savePaper: (sid: string, pid: string) => call<Session>('POST', `/sessions/${sid}/papers/${pid}/save`),
  unsavePaper: (sid: string, pid: string) => call<Session>('DELETE', `/sessions/${sid}/papers/${pid}/save`),
  async uploadPaper(sid: string, pid: string, file: File): Promise<Session> {
    const res = await fetch(`/api/sessions/${sid}/papers/${pid}/upload?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/pdf' },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Upload failed');
    return data;
  },

  openViewer: (sid: string, paperId: string, hopId?: string) => call<Session>('POST', `/sessions/${sid}/viewers`, { paperId, hopId }),
  patchViewer: (sid: string, vid: string, b: { lastPage?: number; lastScroll?: number }) => call<Session>('PATCH', `/sessions/${sid}/viewers/${vid}`, b),
  closeViewer: (sid: string, vid: string) => call<Session>('DELETE', `/sessions/${sid}/viewers/${vid}`),

  addHighlight: (sid: string, b: { paperId: string; rects: PageRect[]; text: string; color: HighlightColor; note?: string }) => call<Session>('POST', `/sessions/${sid}/highlights`, b),
  patchHighlight: (sid: string, hid: string, b: { color: HighlightColor }) => call<Session>('PATCH', `/sessions/${sid}/highlights/${hid}`, b),
  deleteHighlight: (sid: string, hid: string) => call<Session>('DELETE', `/sessions/${sid}/highlights/${hid}`),
  addNote: (sid: string, hid: string, text: string) => call<Session>('POST', `/sessions/${sid}/highlights/${hid}/notes`, { text }),
  editNote: (sid: string, hid: string, nid: string, text: string) => call<Session>('PATCH', `/sessions/${sid}/highlights/${hid}/notes/${nid}`, { text }),
  deleteNote: (sid: string, hid: string, nid: string) => call<Session>('DELETE', `/sessions/${sid}/highlights/${hid}/notes/${nid}`),

  resolve: (b: { referenceText: string; marker?: string; query?: string; source?: { arxivId?: string; doi?: string; title?: string } }) => call<ResolveResponse>('POST', '/resolve', b),
  addHop: (
    sid: string,
    b: {
      fromPaperId: string;
      fromViewerId?: string;
      page: number;
      anchorRects: PageRect[];
      marker?: string;
      context: string;
      referenceText: string;
      target?: Candidate | { title: string; authors: string[] };
      toPaperId?: string;
      source?: string;
    },
  ) => call<Session>('POST', `/sessions/${sid}/hops`, b),
  deleteHop: (sid: string, hopId: string) => call<Session>('DELETE', `/sessions/${sid}/hops/${hopId}`),

  addMapNote: (sid: string, b: { text?: string; color?: HighlightColor; anchorPaperId?: string; dx: number; dy: number }) => call<Session>('POST', `/sessions/${sid}/map/notes`, b),
  patchMapNote: (sid: string, nid: string, b: { text?: string; color?: HighlightColor; anchorPaperId?: string | null; dx?: number; dy?: number }) =>
    call<Session>('PATCH', `/sessions/${sid}/map/notes/${nid}`, b),
  deleteMapNote: (sid: string, nid: string) => call<Session>('DELETE', `/sessions/${sid}/map/notes/${nid}`),
  addMapLink: (sid: string, b: { from: MapEndpoint; to: MapEndpoint; label?: string }) => call<Session>('POST', `/sessions/${sid}/map/links`, b),
  patchMapLink: (sid: string, lid: string, b: { label?: string; reverse?: boolean }) => call<Session>('PATCH', `/sessions/${sid}/map/links/${lid}`, b),
  deleteMapLink: (sid: string, lid: string) => call<Session>('DELETE', `/sessions/${sid}/map/links/${lid}`),
};

type ResolveBody = { referenceText: string; marker?: string; source?: { arxivId?: string; doi?: string; title?: string } };
const resolved = new Map<string, Promise<ResolveResponse>>();

/** The lookup for a bibliography entry, made once per entry and shared by the hover preview and the citation panel. */
export function resolveCached(b: ResolveBody): Promise<ResolveResponse> {
  const key = JSON.stringify([b.referenceText.replace(/\s+/g, ' ').trim(), b.source?.arxivId, b.source?.doi]);
  let p = resolved.get(key);
  if (!p) {
    p = api.resolve(b);
    resolved.set(key, p);
    // Failed or partial lookups are tried again next time.
    p.then((r) => r.unavailable.length && resolved.delete(key), () => resolved.delete(key));
    if (resolved.size > 400) resolved.delete(resolved.keys().next().value!);
  }
  return p;
}

export type PdfLoad = { ok: true; data: ArrayBuffer } | { ok: false; problem: PdfError };

/** Download the PDF bytes through the local server, reporting progress. */
export async function loadPdf(sid: string, pid: string, onProgress: (fraction: number | null) => void, signal: AbortSignal): Promise<PdfLoad> {
  const res = await fetch(`/api/sessions/${sid}/papers/${pid}/pdf`, { signal });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    if (body?.error === 'needs_upload') return { ok: false, problem: body };
    return { ok: false, problem: { error: 'needs_upload', reason: 'unreachable', detail: body?.error || `The server answered ${res.status}.` } };
  }
  const total = Number(res.headers.get('content-length') || 0);
  if (!res.body) return { ok: true, data: await res.arrayBuffer() };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress(total ? got / total : null);
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return { ok: true, data: out.buffer };
}

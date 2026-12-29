import { useCallback, useEffect, useState } from 'react';
import type { Highlight, Hop, Session } from '../../shared/types';
import { api } from '../api';
import { PdfViewer, type FocusRequest } from './PdfViewer';
import { Sidebar } from './Sidebar';
import { TraceMap } from './TraceMap';
import { plural } from '../util';

export function SessionView({ id, onHome }: { id: string; onHome: () => void }) {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mapOpen, setMapOpen] = useState(() => localStorage.getItem(`rja-map-${id}`) === '1');
  const [selectedHl, setSelectedHl] = useState<string | undefined>();
  const [focusNoteFor, setFocusNoteFor] = useState<string | undefined>();
  const [focus, setFocus] = useState<Record<string, FocusRequest>>({});
  const [editingTitle, setEditingTitle] = useState(false);

  useEffect(() => {
    api.getSession(id).then(setSession, (e) => setError(e.message));
  }, [id]);
  useEffect(() => {
    localStorage.setItem(`rja-map-${id}`, mapOpen ? '1' : '0');
  }, [id, mapOpen]);
  useEffect(() => {
    if (session) document.title = `${session.title} · Reading Journey`;
  }, [session?.title]);

  const onSession = useCallback((s: Session) => setSession(s), []);
  const onSelectHighlight = useCallback((hid: string | undefined, opts?: { focusNote?: boolean }) => {
    setSelectedHl(hid);
    setFocusNoteFor(opts?.focusNote ? hid : undefined);
  }, []);

  if (error) {
    return (
      <div className="page-center">
        <p>{error}</p>
        <button className="btn" onClick={onHome}>
          Back to sessions
        </button>
      </div>
    );
  }
  if (!session) return <div className="page-center">Loading session…</div>;

  const viewer = session.viewers.find((v) => v.id === session.activeViewerId) ?? session.viewers[0];
  const paper = session.papers[viewer.paperId];
  const hop = viewer.hopId ? session.hops.find((h) => h.id === viewer.hopId) : undefined;

  const activate = async (vid: string, req?: Omit<FocusRequest, 'key'>) => {
    if (req) setFocus((f) => ({ ...f, [vid]: { ...req, key: Date.now() } }));
    setMapOpen(false);
    if (vid !== session.activeViewerId) {
      setSession({ ...session, activeViewerId: vid });
      api.patchSession(session.id, { activeViewerId: vid }).catch(() => {});
    }
  };

  /** Open a paper: reuse a viewer already showing it, or open a new one. */
  const openPaper = async (paperId: string, req?: Omit<FocusRequest, 'key'>) => {
    const existing = session.viewers.find((v) => v.paperId === paperId);
    if (existing) return activate(existing.id, req);
    const s = await api.openViewer(session.id, paperId);
    setSession(s);
    setMapOpen(false);
    if (req && s.activeViewerId) setFocus((f) => ({ ...f, [s.activeViewerId!]: { ...req, key: Date.now() } }));
  };

  const openHop = (h: Hop, side: 'from' | 'to') => {
    if (side === 'from') {
      const req = { rects: h.anchorRects.length ? h.anchorRects : [{ page: h.page, x: 0, y: 0, w: 1, h: 0.02 }], flash: true };
      const v = session.viewers.find((x) => x.id === h.fromViewerId) ?? session.viewers.find((x) => x.paperId === h.fromPaperId);
      if (v) return activate(v.id, req);
      return openPaper(h.fromPaperId, req);
    }
    const v = session.viewers.find((x) => x.id === h.toViewerId) ?? session.viewers.find((x) => x.paperId === h.toPaperId);
    if (v) return activate(v.id);
    return openPaper(h.toPaperId);
  };

  const selectFromSidebar = (h: Highlight) => {
    setSelectedHl(h.id);
    setFocus((f) => ({ ...f, [viewer.id]: { rects: h.rects, key: Date.now() } }));
  };

  const depth = (vid: string) => {
    let d = 0;
    let v = session.viewers.find((x) => x.id === vid);
    const seen = new Set<string>();
    while (v?.hopId && !seen.has(v.id) && d < 20) {
      seen.add(v.id);
      const h = session.hops.find((x) => x.id === v!.hopId);
      d++;
      v = h?.fromViewerId ? session.viewers.find((x) => x.id === h.fromViewerId) : undefined;
    }
    return d;
  };

  return (
    <div className="session">
      <header className="session-header">
        <button className="icon-btn" onClick={onHome} title="All sessions">
          ← Sessions
        </button>
        {editingTitle ? (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const t = new FormData(e.currentTarget).get('t') as string;
              if (t.trim()) setSession(await api.patchSession(session.id, { title: t }));
              setEditingTitle(false);
            }}
          >
            <input name="t" defaultValue={session.title} autoFocus onBlur={(e) => e.currentTarget.form?.requestSubmit()} />
          </form>
        ) : (
          <h1 onDoubleClick={() => setEditingTitle(true)} title="Double-click to rename">
            {session.title}
          </h1>
        )}
        <span className="spacer" />
        <span className="muted small">
          {plural(Object.keys(session.papers).length, 'paper')} · {plural(session.hops.length, 'hop')}
        </span>
        <label className="toggle" data-testid="map-toggle">
          <input type="checkbox" checked={mapOpen} onChange={(e) => setMapOpen(e.target.checked)} />
          <span className="track">
            <span className="thumb" />
          </span>
          Trace map
        </label>
      </header>

      <nav className="tabs" aria-label="Open viewers">
        {session.viewers.map((v) => {
          const p = session.papers[v.paperId];
          const d = depth(v.id);
          return (
            <div key={v.id} className={`tab${v.id === viewer.id && !mapOpen ? ' active' : ''}`} data-testid="viewer-tab">
              <button className="tab-main" onClick={() => activate(v.id)} title={p?.title}>
                {d > 0 && <span className="tab-depth">{'↳'.repeat(Math.min(d, 3))}</span>}
                {(p?.title || 'Untitled').slice(0, 42)}
                {(p?.title?.length ?? 0) > 42 ? '…' : ''}
              </button>
              {session.viewers.length > 1 && (
                <button className="tab-close" aria-label="Close viewer" onClick={async () => setSession(await api.closeViewer(session.id, v.id))}>
                  ×
                </button>
              )}
            </div>
          );
        })}
      </nav>

      <main className="session-main">
        {mapOpen ? (
          <TraceMap session={session} activePaperId={paper?.id} onSession={onSession} onOpenPaper={(pid) => openPaper(pid)} onOpenHop={openHop} />
        ) : paper ? (
          <>
            <PdfViewer
              key={viewer.id}
              session={session}
              viewer={viewer}
              paper={paper}
              hop={hop}
              onSession={onSession}
              selectedHighlightId={selectedHl}
              onSelectHighlight={onSelectHighlight}
              focusRequest={focus[viewer.id]}
              onGoToHopSource={(h) => openHop(h, 'from')}
            />
            <Sidebar session={session} paper={paper} selectedHighlightId={selectedHl} focusNoteFor={focusNoteFor} onSelect={selectFromSidebar} onSession={onSession} onOpenHop={openHop} />
          </>
        ) : (
          <div className="page-center">This viewer’s paper is missing.</div>
        )}
      </main>
    </div>
  );
}

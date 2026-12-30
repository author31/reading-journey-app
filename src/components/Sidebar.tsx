import { useEffect, useRef, useState } from 'react';
import type { Highlight, Hop, Paper, Session } from '../../shared/types';
import { api } from '../api';
import { HopBanner } from './HopBanner';
import { COLORS } from './PdfViewer';
import { plural } from '../util';

interface Props {
  session: Session;
  paper: Paper;
  /** The citation this viewer was opened from. */
  hop?: Hop;
  selectedHighlightId?: string;
  focusNoteFor?: string;
  onSelect: (h: Highlight) => void;
  onSession: (s: Session) => void;
  onOpenHop: (hop: Hop, side: 'from' | 'to') => void;
}

export function Sidebar({ session, paper, hop, selectedHighlightId, focusNoteFor, onSelect, onSession, onOpenHop }: Props) {
  const hls = session.highlights
    .filter((h) => h.paperId === paper.id)
    .sort((a, b) => a.page - b.page || (a.rects[0]?.y ?? 0) - (b.rects[0]?.y ?? 0));
  const out = session.hops.filter((h) => h.fromPaperId === paper.id);
  const inc = session.hops.filter((h) => h.toPaperId === paper.id);
  const fromPaper = hop && session.papers[hop.fromPaperId];
  const noteCount = hls.reduce((n, h) => n + h.notes.length, 0);

  return (
    <aside className="sidebar" data-testid="sidebar">
      <section className="paper-card">
        <h2 title={paper.title}>{paper.title || 'Untitled paper'}</h2>
        <p className="muted">{[paper.authors.slice(0, 4).join(', ') + (paper.authors.length > 4 ? ' et al.' : ''), paper.year, paper.venue].filter(Boolean).join(' · ')}</p>
        <div className="links">
          {paper.landingUrl && (
            <a href={paper.landingUrl} target="_blank" rel="noreferrer noopener">
              Paper page ↗
            </a>
          )}
          {paper.arxivId && <span className="tag">arXiv {paper.arxivId}</span>}
          {paper.doi && <span className="tag" title={paper.doi}>DOI</span>}
        </div>
      </section>

      {hop && fromPaper && <HopBanner key={hop.id} hop={hop} fromPaper={fromPaper} onBack={() => onOpenHop(hop, 'from')} />}

      {(inc.length > 0 || out.length > 0) && (
        <section className="hops-card">
          {inc.length > 0 && (
            <>
              <div className="label">Reached from</div>
              {inc.map((h) => (
                <button key={h.id} className="hop-row" onClick={() => onOpenHop(h, 'from')} title="Go to the citing passage">
                  ↖ {session.papers[h.fromPaperId]?.title || 'Untitled'} <span className="muted">p.{h.page}</span>
                </button>
              ))}
            </>
          )}
          {out.length > 0 && (
            <>
              <div className="label">Citations you followed</div>
              {out.map((h) => (
                <button key={h.id} className="hop-row" onClick={() => onOpenHop(h, 'to')} title="Open the cited paper">
                  ↘ {h.marker ? <span className="marker-chip">{h.marker}</span> : null} {session.papers[h.toPaperId]?.title || 'Untitled'}
                </button>
              ))}
            </>
          )}
        </section>
      )}

      <section className="hl-list">
        <div className="label">
          Highlights and notes <span className="muted">({plural(hls.length, 'highlight')} · {plural(noteCount, 'note')})</span>
        </div>
        {hls.length === 0 && <p className="muted small">Select text in the PDF to highlight it. Notes go under highlights.</p>}
        {hls.map((h) => (
          <HighlightCard key={h.id} h={h} session={session} selected={h.id === selectedHighlightId} autoFocus={focusNoteFor === h.id} onSelect={() => onSelect(h)} onSession={onSession} />
        ))}
      </section>
    </aside>
  );
}

function HighlightCard({ h, session, selected, autoFocus, onSelect, onSession }: { h: Highlight; session: Session; selected: boolean; autoFocus: boolean; onSelect: () => void; onSession: (s: Session) => void }) {
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [adding, setAdding] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const ta = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selected]);
  useEffect(() => {
    if (autoFocus) {
      setAdding(true);
      setTimeout(() => ta.current?.focus(), 50);
    }
  }, [autoFocus]);

  const run = async (p: Promise<Session>) => {
    try {
      onSession(await p);
    } catch (e: any) {
      alert(e.message);
    }
  };

  return (
    <div ref={ref} className={`hl-card${selected ? ' selected' : ''}`} data-testid="highlight-card">
      <div className={`hl-bar rja-${h.color}`} />
      <div className="hl-body">
        <blockquote onClick={onSelect} title="Show in the PDF">
          {h.text.length > 280 ? h.text.slice(0, 280) + '…' : h.text}
          <span className="muted small"> · p.{h.page}</span>
        </blockquote>
        {h.notes.map((n) =>
          editing === n.id ? (
            <div key={n.id} className="note editing">
              <textarea value={editText} onChange={(e) => setEditText(e.target.value)} rows={3} autoFocus />
              <div className="row">
                <button className="btn small primary" onClick={() => run(api.editNote(session.id, h.id, n.id, editText)).then(() => setEditing(null))} disabled={!editText.trim()}>
                  Save
                </button>
                <button className="btn small ghost" onClick={() => setEditing(null)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div key={n.id} className="note" data-testid="note">
              <p>{n.text}</p>
              <div className="note-actions">
                <span className="muted small">{new Date(n.updatedAt ?? n.createdAt).toLocaleString()}</span>
                <button className="link-btn" onClick={() => { setEditing(n.id); setEditText(n.text); }}>
                  edit
                </button>
                <button className="link-btn danger" onClick={() => confirm('Delete this note?') && run(api.deleteNote(session.id, h.id, n.id))}>
                  delete
                </button>
              </div>
            </div>
          ),
        )}
        {adding ? (
          <form
            className="note-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim()) run(api.addNote(session.id, h.id, draft)).then(() => setDraft(''));
            }}
          >
            <textarea
              ref={ta}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={3}
              placeholder="Write a note about this highlight"
              data-testid="note-input"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.currentTarget.form as HTMLFormElement).requestSubmit();
              }}
            />
            <div className="row">
              <button className="btn small primary" disabled={!draft.trim()}>
                Add note
              </button>
              <button type="button" className="btn small ghost" onClick={() => setAdding(false)}>
                Close
              </button>
            </div>
          </form>
        ) : (
          <div className="hl-actions">
            <button className="link-btn" onClick={() => setAdding(true)}>
              + note
            </button>
            <span className="swatches">
              {COLORS.map((c) => (
                <button key={c} className={`swatch tiny rja-${c}${c === h.color ? ' on' : ''}`} aria-label={`Color ${c}`} onClick={() => run(api.patchHighlight(session.id, h.id, { color: c }))} />
              ))}
            </span>
            <button className="link-btn danger" onClick={() => confirm(h.notes.length ? 'Delete this highlight and its notes?' : 'Delete this highlight?') && run(api.deleteHighlight(session.id, h.id))}>
              delete
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

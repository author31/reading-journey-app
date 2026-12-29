import { useEffect, useMemo, useRef, useState } from 'react';
import type { Candidate, PageRect, Paper, Session, Viewer } from '../../shared/types';
import { api, resolveCached } from '../api';
import { MarkedContext } from './HopBanner';

export interface CitationDraft {
  marker?: string;
  context: string;
  referenceText: string;
  page: number;
  anchorRects: PageRect[];
  dest?: string | unknown[];
  clientX: number;
  clientY: number;
}

interface Props {
  draft: CitationDraft;
  session: Session;
  viewer: Viewer;
  paper: Paper;
  wrapRect: DOMRect;
  onClose: () => void;
  onJump?: () => void;
  onSession: (s: Session) => void;
}

const confLabel = (c: number) => (c >= 0.85 ? 'Strong match' : c >= 0.65 ? 'Likely match' : 'Possible match');

export function CitationPanel({ draft, session, viewer, paper, wrapRect, onClose, onJump, onSession }: Props) {
  const [reference, setReference] = useState(draft.referenceText);
  const [context, setContext] = useState(draft.context);
  const [editing, setEditing] = useState(!draft.referenceText);
  const [query, setQuery] = useState('');
  const [link, setLink] = useState('');
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const source = useMemo(() => ({ arxivId: paper.arxivId, doi: paper.doi, title: paper.title }), [paper]);

  async function search(opts: { query?: string } = {}) {
    setSearching(true);
    setError(null);
    try {
      const res = opts.query ? await api.resolve({ referenceText: reference, marker: draft.marker, query: opts.query, source }) : await resolveCached({ referenceText: reference, marker: draft.marker, source });
      setCandidates(res.candidates);
      setUnavailable(res.unavailable);
    } catch (e: any) {
      setError(e.message);
      setCandidates([]);
    } finally {
      setSearching(false);
    }
  }

  useEffect(() => {
    if (draft.referenceText) search();
    else setCandidates([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const inSession = (c: Candidate) =>
    Object.values(session.papers).find((p) => (p.arxivId && c.arxivId && p.arxivId === c.arxivId) || (p.doi && c.doi && p.doi.toLowerCase() === c.doi.toLowerCase()));

  async function hop(body: { target?: Candidate | { title: string; authors: string[] }; source?: string; key: string }) {
    setOpening(body.key);
    setError(null);
    try {
      const s = await api.addHop(session.id, {
        fromPaperId: paper.id,
        fromViewerId: viewer.id,
        page: draft.page,
        anchorRects: draft.anchorRects,
        marker: draft.marker,
        context,
        referenceText: reference,
        target: body.target,
        source: body.source,
      });
      onSession(s);
      onClose();
    } catch (e: any) {
      setError(e.message);
      setOpening(null);
    }
  }

  // Place the panel next to the click, inside the viewer.
  const width = 460;
  const left = Math.min(Math.max(12, draft.clientX - wrapRect.left - width / 2), wrapRect.width - width - 12);
  const below = draft.clientY - wrapRect.top + 18;
  const top = below > wrapRect.height - 380 ? Math.max(60, draft.clientY - wrapRect.top - 400) : below;

  return (
    <div className="citation-panel" ref={panelRef} style={{ left, top, width }} role="dialog" aria-label="Follow citation" data-testid="citation-panel">
      <div className="cp-head">
        <strong>Follow citation{draft.marker ? ` ${draft.marker}` : ''}</strong>
        <button className="icon-btn" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>

      {context && !editing && (
        <div className="cp-section">
          <div className="label">Cited here (page {draft.page})</div>
          <p className="context">
            <MarkedContext context={context} marker={draft.marker} />
          </p>
        </div>
      )}

      <div className="cp-section">
        <div className="label">
          Reference
          <button className="link-btn" onClick={() => setEditing((e) => !e)}>
            {editing ? 'done' : 'edit'}
          </button>
        </div>
        {editing ? (
          <>
            <textarea value={reference} onChange={(e) => setReference(e.target.value)} rows={4} placeholder="Paste or type the bibliography entry" />
            <div className="label">Citation context</div>
            <textarea value={context} onChange={(e) => setContext(e.target.value)} rows={3} placeholder="The sentence where the paper is cited (optional)" />
            <button className="btn small" onClick={() => { setEditing(false); search(); }} disabled={!reference.trim()}>
              Find this paper
            </button>
          </>
        ) : (
          <p className="reference">{reference || <em>No reference text found.</em>}</p>
        )}
      </div>

      <div className="cp-section">
        {searching && <p className="muted">Looking up the cited paper…</p>}
        {!searching && candidates && candidates.length === 0 && reference && <p className="muted">No match found. Try a title search or paste its link below.</p>}
        {!searching &&
          candidates?.map((c, i) => {
            const existing = inSession(c);
            return (
              <div key={i} className={`candidate${i === 0 ? ' top' : ''}`} data-testid="candidate">
                <div className="cand-main">
                  <div className="cand-title">{c.title || 'Untitled'}</div>
                  <div className="cand-meta">
                    {[c.authors.slice(0, 3).join(', ') + (c.authors.length > 3 ? ' et al.' : ''), c.year, c.venue].filter(Boolean).join(' · ')}
                  </div>
                  <div className="cand-tags">
                    <span className={`tag ${c.confidence >= 0.85 ? 'good' : c.confidence >= 0.65 ? 'ok' : 'weak'}`}>{confLabel(c.confidence)}</span>
                    {c.arxivId && <span className="tag">arXiv {c.arxivId}</span>}
                    {!c.arxivId && c.doi && <span className="tag">DOI</span>}
                    {!c.pdfUrl && <span className="tag weak">No free PDF found</span>}
                    {existing && <span className="tag">Already in this session</span>}
                    <span className="tag soft">via {c.via}</span>
                  </div>
                </div>
                <button className="btn primary small" disabled={!!opening} onClick={() => hop({ target: c, key: `c${i}` })}>
                  {opening === `c${i}` ? 'Opening…' : 'Open'}
                </button>
              </div>
            );
          })}
        {unavailable.length > 0 && <p className="muted small">Could not reach {unavailable.join(', ')}, so the search may be incomplete.</p>}
        {error && <p className="error">{error}</p>}
      </div>

      <div className="cp-section cp-alt">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim()) search({ query });
          }}
        >
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by title" />
          <button className="btn small" disabled={!query.trim() || searching}>
            Search
          </button>
        </form>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (link.trim()) hop({ source: link.trim(), key: 'link' });
          }}
        >
          <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="Or paste its link: arXiv, DOI or PDF" />
          <button className="btn small" disabled={!link.trim() || !!opening}>
            {opening === 'link' ? 'Opening…' : 'Open'}
          </button>
        </form>
        <div className="cp-actions">
          <button
            className="link-btn"
            disabled={!!opening}
            onClick={() => hop({ target: { title: (query || reference).slice(0, 200) || 'Cited paper', authors: [] }, key: 'none' })}
            title="Record the hop now and upload the PDF in the new viewer"
          >
            Record hop and upload the PDF myself
          </button>
          {onJump && (
            <button className="link-btn" onClick={onJump}>
              Just go to the reference in this paper
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

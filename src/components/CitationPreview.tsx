import { useEffect, useState } from 'react';
import type { Candidate, Paper, Session } from '../../shared/types';
import { parseReference, shortAuthors } from '../../shared/reference';
import { resolveCached } from '../api';

export interface PreviewEntry {
  /** Reference number, when the bibliography is numbered. */
  label?: string;
  /** The bibliography entry as printed ('' when it could not be found). */
  text: string;
}

export interface CitationPreviewState {
  key: string;
  marker?: string;
  /** Linked citations open the citation panel on click; unlinked ones are followed by selecting them. */
  linked: boolean;
  entries: PreviewEntry[];
  /** The hovered citation, in viewport pixels. */
  anchor: { left: number; right: number; top: number; bottom: number };
}

interface Props {
  preview: CitationPreviewState;
  wrapRect: DOMRect;
  session: Session;
  paper: Paper;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}

const WIDTH = 390;
const MAX_LISTED = 6;

/** The reference a citation points to, shown while the pointer rests on the citation (like Zotero's reader). */
export function CitationPreview({ preview, wrapRect, session, paper, onPointerEnter, onPointerLeave }: Props) {
  const single = preview.entries.length === 1 ? preview.entries[0] : null;
  const [match, setMatch] = useState<Candidate | null>(null);
  const [looking, setLooking] = useState(false);

  useEffect(() => {
    setMatch(null);
    if (!single?.text) return;
    let live = true;
    setLooking(true);
    resolveCached({ referenceText: single.text, source: { arxivId: paper.arxivId, doi: paper.doi, title: paper.title } })
      .then((r) => live && setMatch(r.candidates[0] && r.candidates[0].confidence >= 0.65 ? r.candidates[0] : null))
      .catch(() => {})
      .finally(() => live && setLooking(false));
    return () => {
      live = false;
    };
  }, [preview.key, single?.text, paper.arxivId, paper.doi, paper.title]);

  const left = Math.min(Math.max(8, preview.anchor.left - wrapRect.left - 24), wrapRect.width - WIDTH - 8);
  const roomBelow = wrapRect.bottom - preview.anchor.bottom;
  const above = roomBelow < 260 && preview.anchor.top - wrapRect.top > roomBelow;
  const style = above
    ? { left, width: WIDTH, top: preview.anchor.top - wrapRect.top - 8, transform: 'translateY(-100%)' }
    : { left, width: WIDTH, top: preview.anchor.bottom - wrapRect.top + 8 };

  return (
    <div className="cite-preview" style={style} role="tooltip" data-testid="cite-preview" onMouseEnter={onPointerEnter} onMouseLeave={onPointerLeave}>
      {single ? <One entry={single} marker={preview.marker} match={match} looking={looking} session={session} linked={preview.linked} /> : <Many entries={preview.entries} marker={preview.marker} />}
    </div>
  );
}

function One({ entry, marker, match, looking, session, linked }: { entry: PreviewEntry; marker?: string; match: Candidate | null; looking: boolean; session: Session; linked: boolean }) {
  if (!entry.text) return <p className="cpv-muted">{marker ? `${marker}: ` : ''}The reference entry could not be read from this PDF.</p>;
  const p = parseReference(entry.text);
  const title = match?.title || p.title;
  const authors = match?.authors.length ? shortAuthors(match.authors) : shortAuthors(p.authors, p.etAl);
  const year = match?.year ? String(match.year) : p.year;
  const venue = match?.venue || p.venue;
  const arxivId = match?.arxivId ?? p.arxivId;
  const doi = match?.doi ?? p.doi;
  const inSession = Object.values(session.papers).some(
    (sp) => (arxivId && sp.arxivId === arxivId) || (doi && sp.doi?.toLowerCase() === doi.toLowerCase()),
  );
  return (
    <>
      <div className="cpv-head">
        {marker && <span className="cpv-marker">{marker}</span>}
        {inSession && <span className="tag">In this session</span>}
      </div>
      <div className="cpv-title" data-testid="cite-preview-title">
        {title}
      </div>
      {authors && <div className="cpv-authors">{authors}</div>}
      {(venue || year) && <div className="cpv-venue">{[venue, year].filter(Boolean).join(' · ')}</div>}
      {(arxivId || doi) && (
        <div className="cpv-ids">
          {arxivId && <span className="tag">arXiv:{arxivId}</span>}
          {doi && <span className="tag">DOI: {doi}</span>}
        </div>
      )}
      <p className="cpv-raw" title={entry.text}>
        {entry.text}
      </p>
      <div className="cpv-foot">
        {looking ? 'Looking it up…' : match ? `Matched via ${match.via}` : 'As printed in the reference list'}
        <span>{linked ? ' · Click to follow' : ' · Select it and choose Follow citation to open it'}</span>
      </div>
    </>
  );
}

function Many({ entries, marker }: { entries: PreviewEntry[]; marker?: string }) {
  const shown = entries.slice(0, MAX_LISTED);
  return (
    <>
      <div className="cpv-head">
        {marker && <span className="cpv-marker">{marker}</span>}
        <span className="cpv-muted">{entries.length} references</span>
      </div>
      <ol className="cpv-list">
        {shown.map((e, i) => {
          const p = e.text ? parseReference(e.text) : null;
          return (
            <li key={i}>
              {e.label && <span className="cpv-num">[{e.label}]</span>}
              {p ? (
                <span>
                  <strong>{p.title}</strong>
                  {[shortAuthors(p.authors, p.etAl, 2), p.year].filter(Boolean).length > 0 && (
                    <span className="cpv-muted"> · {[shortAuthors(p.authors, p.etAl, 2), p.year].filter(Boolean).join(', ')}</span>
                  )}
                </span>
              ) : (
                <span className="cpv-muted">Not found in the reference list</span>
              )}
            </li>
          );
        })}
      </ol>
      {entries.length > MAX_LISTED && <div className="cpv-foot">and {entries.length - MAX_LISTED} more</div>}
    </>
  );
}

import { useState } from 'react';
import type { Hop, Paper } from '../../shared/types';

/** The citation context with the marker emphasised. */
export function MarkedContext({ context, marker }: { context: string; marker?: string }) {
  const m = marker?.trim();
  const i = m ? context.indexOf(m) : -1;
  if (!m || i < 0) return <>{context}</>;
  return (
    <>
      {context.slice(0, i)}
      <mark className="marker">{m}</mark>
      {context.slice(i + m.length)}
    </>
  );
}

export function HopBanner({ hop, fromPaper, onBack }: { hop: Hop; fromPaper: Paper; onBack: () => void }) {
  const [showRef, setShowRef] = useState(false);
  return (
    <div className="hop-banner" data-testid="hop-banner">
      <div className="hop-top">
        <span className="hop-label">
          Cited in <strong>{fromPaper.title || 'the previous paper'}</strong>, page {hop.page}
          {hop.marker ? ` as ${hop.marker}` : ''}
        </span>
        <button className="btn small ghost" onClick={onBack}>
          ↩ Back to the citing passage
        </button>
      </div>
      {hop.context ? (
        <p className="hop-context">
          “<MarkedContext context={hop.context} marker={hop.marker} />”
        </p>
      ) : (
        <p className="hop-context muted">No citation sentence was recorded for this hop.</p>
      )}
      {hop.referenceText && (
        <button className="link-btn" onClick={() => setShowRef((s) => !s)}>
          {showRef ? 'Hide reference' : 'Show reference'}
        </button>
      )}
      {showRef && <p className="hop-ref">{hop.referenceText}</p>}
    </div>
  );
}

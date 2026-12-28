import { useRef, useState } from 'react';
import type { Paper, PdfError, Session } from '../../shared/types';
import { api } from '../api';

const WHY: Record<PdfError['reason'], string> = {
  auth: 'This paper’s source needs you to sign in or have access, so it can’t be shown from the web.',
  not_pdf: 'The source sent a web page instead of a PDF, so it can’t be shown from the web.',
  unreachable: 'The PDF couldn’t be downloaded from its source.',
  no_url: 'No free PDF link was found for this paper.',
  too_large: 'This PDF is too large to show from the web.',
};

export function UploadPrompt({ session, paper, problem, onSession, onRetry }: { session: Session; paper: Paper; problem: PdfError; onSession: (s: Session) => void; onRetry: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [link, setLink] = useState('');
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  async function upload(file?: File) {
    if (!file) return;
    setBusy(true);
    setErr(null);
    try {
      onSession(await api.uploadPaper(session.id, paper.id, file));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function useLink(e: React.FormEvent) {
    e.preventDefault();
    if (!link.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      onSession(await api.patchPaper(session.id, paper.id, { source: link.trim() }));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="overlay-center">
      <div
        className={`upload-card${drag ? ' drag' : ''}`}
        data-testid="upload-prompt"
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          upload(e.dataTransfer.files[0]);
        }}
      >
        <h3>{paper.title || 'This paper'}</h3>
        <p>{WHY[problem.reason]}</p>
        {problem.reason !== 'no_url' && <p className="muted small">{problem.detail}</p>}
        <p>Upload the PDF and it will be kept with this session.</p>
        <div className="row">
          <button className="btn primary" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? 'Working…' : 'Upload PDF'}
          </button>
          {problem.landingUrl && (
            <a className="btn ghost" href={problem.landingUrl} target="_blank" rel="noreferrer noopener">
              Open the paper’s page ↗
            </a>
          )}
          {(problem.reason === 'unreachable' || problem.reason === 'too_large') && (
            <button className="btn ghost" onClick={onRetry}>
              Try again
            </button>
          )}
        </div>
        <input ref={input} type="file" accept="application/pdf,.pdf" hidden onChange={(e) => upload(e.target.files?.[0])} data-testid="upload-input" />
        <form className="row" onSubmit={useLink}>
          <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="Or try another link (arXiv, DOI, PDF)" />
          <button className="btn" disabled={busy || !link.trim()}>
            Use link
          </button>
        </form>
        <p className="muted small">You can also drop the PDF file here.</p>
        {err && <p className="error">{err}</p>}
      </div>
    </div>
  );
}

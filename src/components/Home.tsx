import { useEffect, useRef, useState } from 'react';
import type { SessionSummary } from '../../shared/types';
import { api } from '../api';

export function Home({ onOpen }: { onOpen: (id: string) => void }) {
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null);
  const [title, setTitle] = useState('');
  const [source, setSource] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const refresh = () => api.listSessions().then(setSessions, (e) => setError(e.message));
  useEffect(() => {
    refresh();
    document.title = 'Reading Journey';
  }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (file) {
        const s = await api.createSession({ title, upload: true, fileName: file.name });
        await api.uploadPaper(s.id, s.rootPaperId, file);
        onOpen(s.id);
      } else {
        const s = await api.createSession({ title, source });
        onOpen(s.id);
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="home">
      <header className="home-header">
        <h1>Reading Journey</h1>
        <p className="muted">Read a paper, follow its citations into the cited papers, keep notes under your highlights, and see the whole trail on a map.</p>
      </header>

      <form className="new-session" onSubmit={create} data-testid="new-session-form">
        <h2>New reading session</h2>
        <label>
          Paper link
          <input
            value={source}
            onChange={(e) => {
              setSource(e.target.value);
              if (e.target.value) setFile(null);
            }}
            placeholder="arXiv link or id, DOI, OpenReview, ACL Anthology or a PDF address"
            disabled={!!file}
            name="source"
          />
        </label>
        <div className="or">or</div>
        <div className="row">
          <button type="button" className="btn ghost" onClick={() => fileInput.current?.click()}>
            {file ? `PDF: ${file.name}` : 'Upload a PDF'}
          </button>
          {file && (
            <button type="button" className="link-btn" onClick={() => setFile(null)}>
              remove
            </button>
          )}
          <input
            ref={fileInput}
            type="file"
            accept="application/pdf,.pdf"
            hidden
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setSource('');
            }}
          />
        </div>
        <label>
          Session name <span className="muted small">(optional, defaults to the paper’s title)</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Transformers background reading" name="title" />
        </label>
        <button className="btn primary" disabled={busy || (!source.trim() && !file)}>
          {busy ? 'Starting…' : 'Start reading'}
        </button>
        {error && <p className="error">{error}</p>}
        <p className="muted small">PDFs are shown straight from the paper’s website. A copy is kept only when you choose Save PDF, or when you upload one because the site needs a sign-in.</p>
      </form>

      <section className="session-list">
        <h2>Your sessions</h2>
        {sessions === null && <p className="muted">Loading…</p>}
        {sessions?.length === 0 && <p className="muted">No sessions yet.</p>}
        {sessions?.map((s) => (
          <div key={s.id} className="session-row" data-testid="session-row">
            <button className="session-open" onClick={() => onOpen(s.id)}>
              <strong>{s.title}</strong>
              {s.rootTitle && s.rootTitle !== s.title && <span className="muted"> · starts at {s.rootTitle}</span>}
              <span className="muted small">
                {s.paperCount} paper{s.paperCount === 1 ? '' : 's'} · {s.hopCount} hop{s.hopCount === 1 ? '' : 's'} · {s.noteCount} note{s.noteCount === 1 ? '' : 's'}{s.mapNoteCount ? ` · ${s.mapNoteCount} map note${s.mapNoteCount === 1 ? '' : 's'}` : ''} · updated {new Date(s.updatedAt).toLocaleString()}
              </span>
            </button>
            <button
              className="link-btn danger"
              onClick={async () => {
                if (!confirm(`Delete “${s.title}” with its highlights, notes and any saved PDFs?`)) return;
                await api.deleteSession(s.id);
                refresh();
              }}
            >
              delete
            </button>
          </div>
        ))}
      </section>
    </div>
  );
}

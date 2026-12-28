import { useCallback, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Highlight, HighlightColor, Hop, PageRect, Paper, PdfError, Session, Viewer } from '../../shared/types';
import { api, loadPdf } from '../api';
import { findReferenceByMarker, isClearlyNotCitation, readDestination } from '../pdf/citations';
import { pageAtPoint, pageBox, pageDivs, selectionRects, toPageRect, unionRect } from '../pdf/geometry';
import { PDF_ASSETS, pdfjsLib } from '../pdf/pdfjs';
import { authorYearMarker, getPageText, sentenceAround, snapToNumberedMarker, textInRect } from '../pdf/text';
import { EventBus, PDFLinkService, PDFViewer } from '../pdf/viewerLib';
import { CitationPanel, type CitationDraft } from './CitationPanel';
import { HopBanner } from './HopBanner';
import { UploadPrompt } from './UploadPrompt';

export const COLORS: HighlightColor[] = ['yellow', 'green', 'blue', 'pink', 'purple'];

/** Scroll positions kept in memory so switching tabs returns to the same spot. */
const positions = new Map<string, number>();

export interface FocusRequest {
  key: number;
  rects: PageRect[];
  flash?: boolean;
}

interface Props {
  session: Session;
  viewer: Viewer;
  paper: Paper;
  hop?: Hop;
  onSession: (s: Session) => void;
  selectedHighlightId?: string;
  onSelectHighlight: (id: string | undefined, opts?: { focusNote?: boolean }) => void;
  focusRequest?: FocusRequest;
  onGoToHopSource: (hop: Hop) => void;
}

type LoadState = { status: 'loading'; progress: number | null } | { status: 'problem'; problem: PdfError } | { status: 'ready' } | { status: 'error'; message: string };

interface SelectionMenu {
  left: number;
  top: number;
  rects: PageRect[];
  text: string;
}

export function PdfViewer({ session, viewer, paper, hop, onSession, selectedHighlightId, onSelectHighlight, focusRequest, onGoToHopSource }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerDivRef = useRef<HTMLDivElement>(null);
  const pdfRef = useRef<PDFDocumentProxy | null>(null);
  const pdfViewerRef = useRef<PDFViewer | null>(null);
  const linkRef = useRef<PDFLinkService | null>(null);
  const [load, setLoad] = useState<LoadState>({ status: 'loading', progress: null });
  const [reloadKey, setReloadKey] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(0);
  const [backStack, setBackStack] = useState<number[]>([]);
  const [menu, setMenu] = useState<SelectionMenu | null>(null);
  const [citation, setCitation] = useState<CitationDraft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const lastLinkClick = useRef<{ t: number; rect: PageRect; clientX: number; clientY: number } | null>(null);
  const highlights = session.highlights.filter((h) => h.paperId === paper.id);
  const hlRef = useRef<Highlight[]>(highlights);
  hlRef.current = highlights;
  const selRef = useRef(selectedHighlightId);
  selRef.current = selectedHighlightId;

  const pushBack = useCallback(() => {
    const c = containerRef.current;
    if (c) setBackStack((st) => [...st.slice(-49), c.scrollTop]);
  }, []);

  const drawPage = useCallback((n: number) => {
    const pv = pdfViewerRef.current?.getPageView(n - 1);
    const div: HTMLElement | undefined = pv?.div;
    if (!div) return;
    let layer = div.querySelector<HTMLElement>(':scope > .rja-hl-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'rja-hl-layer';
      div.appendChild(layer);
    }
    layer.replaceChildren();
    for (const h of hlRef.current) {
      for (const r of h.rects) {
        if (r.page !== n) continue;
        const el = document.createElement('div');
        el.className = `rja-hl rja-${h.color}${h.id === selRef.current ? ' rja-selected' : ''}`;
        el.dataset.hl = h.id;
        Object.assign(el.style, { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
        layer.appendChild(el);
      }
    }
  }, []);

  const drawAll = useCallback(() => {
    const v = pdfViewerRef.current;
    if (!v) return;
    for (let i = 1; i <= v.pagesCount; i++) drawPage(i);
  }, [drawPage]);

  const scrollToRect = useCallback((r: PageRect, flash = false) => {
    const c = containerRef.current;
    const pv = pdfViewerRef.current?.getPageView(r.page - 1);
    if (!c || !pv?.div) return;
    const box = pageBox(pv.div);
    const cTop = c.getBoundingClientRect().top;
    c.scrollTop += box.top - cTop + r.y * box.height - 120;
    if (flash) {
      const el = document.createElement('div');
      el.className = 'rja-flash';
      Object.assign(el.style, { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
      pv.div.appendChild(el);
      setTimeout(() => el.remove(), 2600);
    }
  }, []);

  // ----- load the PDF -----
  useEffect(() => {
    const ctrl = new AbortController();
    let pdf: PDFDocumentProxy | null = null;
    let task: ReturnType<typeof pdfjsLib.getDocument> | null = null;
    let cancelled = false;
    setLoad({ status: 'loading', progress: null });
    setBackStack([]);
    setMenu(null);
    setCitation(null);
    (async () => {
      const res = await loadPdf(session.id, paper.id, (f) => !cancelled && setLoad({ status: 'loading', progress: f }), ctrl.signal);
      if (cancelled) return;
      if (!res.ok) return setLoad({ status: 'problem', problem: res.problem });
      task = pdfjsLib.getDocument({ data: new Uint8Array(res.data), ...PDF_ASSETS });
      pdf = await task.promise;
      if (cancelled) return void task.destroy();
      pdfRef.current = pdf;
      const eventBus = new EventBus();
      const linkService = new PDFLinkService({ eventBus });
      const v = new PDFViewer({ container: containerRef.current!, viewer: viewerDivRef.current!, eventBus, linkService });
      linkService.setViewer(v);
      pdfViewerRef.current = v;
      linkRef.current = linkService;

      // Citation links: show the citation panel instead of jumping to the bibliography.
      const plainGo = linkService.goToDestination.bind(linkService);
      linkService.goToDestination = async (dest: string | unknown[]) => {
        const click = lastLinkClick.current;
        lastLinkClick.current = null;
        if (click && Date.now() - click.t < 1500 && !isClearlyNotCitation(dest)) {
          const entry = await readDestination(pdf!, dest).catch(() => null);
          if (entry?.isCitation) {
            const pt = await getPageText(pdf!, click.rect.page);
            const under = textInRect(pt, click.rect);
            const num = entry.text.match(/^\s*\[(\d{1,4})\]/)?.[1];
            const ay = num ? null : authorYearMarker(pt.text, under.start, under.end, entry.text);
            const at = num ? snapToNumberedMarker(pt.text, under.start, under.end, num) : (ay ?? under);
            openCitation({
              marker: ay?.text ?? markerFor(under.text, entry.text, pt.text, at.start, at.end),
              context: sentenceAround(pt.text, at.start, at.end),
              referenceText: entry.text,
              page: click.rect.page,
              anchorRects: [click.rect],
              dest,
              clientX: click.clientX,
              clientY: click.clientY,
            });
            return;
          }
        }
        pushBack();
        return plainGo(dest as any);
      };

      eventBus.on('pagesinit', () => {
        v.currentScaleValue = 'page-width';
        setPages(pdf!.numPages);
        const frac = positions.get(viewer.id) ?? viewer.lastScroll;
        requestAnimationFrame(() => {
          const c = containerRef.current;
          if (c && frac) c.scrollTop = frac * c.scrollHeight;
        });
      });
      eventBus.on('pagerendered', (e: { pageNumber: number }) => drawPage(e.pageNumber));
      eventBus.on('pagechanging', (e: { pageNumber: number }) => setPage(e.pageNumber));
      v.setDocument(pdf);
      linkService.setDocument(pdf, null);
      setLoad({ status: 'ready' });

      // Fill in a missing title from the PDF itself.
      if (!paper.title || paper.title === paper.fileName?.replace(/\.pdf$/i, '')) {
        const meta: any = await pdf.getMetadata().catch(() => null);
        const t = String(meta?.info?.Title ?? '').trim();
        if (t && t.length > 4 && !/^untitled|\.dvi$|\.tex$|microsoft word/i.test(t)) onSession(await api.patchPaper(session.id, paper.id, { title: t }));
      }
    })().catch((err) => {
      if (!cancelled && err?.name !== 'AbortError') setLoad({ status: 'error', message: String(err?.message ?? err) });
    });
    return () => {
      cancelled = true;
      ctrl.abort();
      const c = containerRef.current;
      if (c && c.scrollHeight) positions.set(viewer.id, c.scrollTop / c.scrollHeight);
      pdfViewerRef.current?.setDocument(null as any);
      pdfViewerRef.current = null;
      linkRef.current = null;
      task?.destroy();
      pdfRef.current = null;
      viewerDivRef.current?.replaceChildren();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id, paper.id, paper.storage, paper.pdfUrl, viewer.id, reloadKey]);

  useEffect(() => {
    drawAll();
  }, [session.highlights, selectedHighlightId, drawAll]);

  useEffect(() => {
    if (!focusRequest || load.status !== 'ready' || !focusRequest.rects.length) return;
    // Wait a frame so a viewer that just mounted has laid out its pages.
    const t = setTimeout(() => scrollToRect(focusRequest.rects[0], focusRequest.flash), 250);
    return () => clearTimeout(t);
  }, [focusRequest?.key, load.status, scrollToRect]);

  // ----- remember where she was -----
  useEffect(() => {
    const c = containerRef.current;
    if (!c) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      setMenu(null);
      if (c.scrollHeight) positions.set(viewer.id, c.scrollTop / c.scrollHeight);
      clearTimeout(t);
      t = setTimeout(() => {
        if (!c.scrollHeight) return;
        api.patchViewer(session.id, viewer.id, { lastScroll: c.scrollTop / c.scrollHeight, lastPage: pdfViewerRef.current?.currentPageNumber }).catch(() => {});
      }, 1200);
    };
    c.addEventListener('scroll', onScroll);
    return () => {
      clearTimeout(t);
      c.removeEventListener('scroll', onScroll);
    };
  }, [session.id, viewer.id]);

  // ----- clicks: remember link clicks, pick highlights -----
  useEffect(() => {
    const c = containerRef.current;
    if (!c) return;
    const onClickCapture = (ev: MouseEvent) => {
      const section = (ev.target as Element).closest?.('section.linkAnnotation');
      if (!section || !section.hasAttribute('data-internal-link')) return;
      const pageDiv = section.closest<HTMLElement>('.page[data-page-number]');
      if (!pageDiv) return;
      const rect = toPageRect(section.getBoundingClientRect(), pageBox(pageDiv), Number(pageDiv.dataset.pageNumber));
      lastLinkClick.current = { t: Date.now(), rect, clientX: ev.clientX, clientY: ev.clientY };
    };
    const onMouseUp = (ev: MouseEvent) => {
      setTimeout(() => {
        const sel = window.getSelection();
        const wrap = wrapRef.current;
        if (!wrap) return;
        if (sel && !sel.isCollapsed && sel.rangeCount && c.contains(sel.anchorNode)) {
          const text = sel.toString().replace(/\s+/g, ' ').trim();
          const rects = selectionRects(c, sel.getRangeAt(0));
          if (!text || !rects.length) return;
          const w = wrap.getBoundingClientRect();
          setMenu({ left: Math.min(ev.clientX - w.left, w.width - 300), top: ev.clientY - w.top + 14, rects, text });
          return;
        }
        // A plain click on a highlight selects it.
        if ((ev.target as Element).closest?.('section.linkAnnotation')) return;
        const hit = pageAtPoint(c, ev.clientX, ev.clientY);
        if (!hit) return;
        const fx = (ev.clientX - hit.box.left) / hit.box.width;
        const fy = (ev.clientY - hit.box.top) / hit.box.height;
        const h = hlRef.current.find((hh) => hh.rects.some((r) => r.page === hit.page && fx >= r.x && fx <= r.x + r.w && fy >= r.y && fy <= r.y + r.h));
        if (h) onSelectHighlight(h.id);
      }, 0);
    };
    c.addEventListener('click', onClickCapture, true);
    c.addEventListener('mouseup', onMouseUp);
    return () => {
      c.removeEventListener('click', onClickCapture, true);
      c.removeEventListener('mouseup', onMouseUp);
    };
  }, [onSelectHighlight, load.status]);

  function openCitation(d: CitationDraft) {
    setMenu(null);
    setCitation(d);
  }

  function flash(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  }

  async function createHighlight(color: HighlightColor, focusNote = false) {
    if (!menu) return;
    const m = menu;
    setMenu(null);
    window.getSelection()?.removeAllRanges();
    try {
      const s = await api.addHighlight(session.id, { paperId: paper.id, rects: m.rects, text: m.text, color });
      onSession(s);
      const created = s.highlights[s.highlights.length - 1];
      onSelectHighlight(created.id, { focusNote });
    } catch (e: any) {
      flash(e.message);
    }
  }

  async function followSelectionAsCitation() {
    if (!menu || !pdfRef.current) return;
    const m = menu;
    setMenu(null);
    const pdf = pdfRef.current;
    const anchor = unionRect(m.rects);
    const pt = await getPageText(pdf, anchor.page);
    const under = textInRect(pt, anchor);
    const markerLike = m.text.length < 90 && (/\[\s*\d/.test(m.text) || /\b(1[89]|20)\d{2}[a-z]?\b/.test(m.text) || /^\d{1,3}$/.test(m.text));
    let referenceText = m.text;
    let context = '';
    let marker: string | undefined;
    if (markerLike) {
      marker = m.text;
      context = sentenceAround(pt.text, under.start, under.end);
      referenceText = (await findReferenceByMarker(pdf, /^\d{1,3}$/.test(m.text) ? `[${m.text}]` : m.text).catch(() => null)) ?? m.text;
    }
    const w = wrapRef.current!.getBoundingClientRect();
    openCitation({ marker, context, referenceText, page: anchor.page, anchorRects: m.rects, clientX: w.left + m.left, clientY: w.top + m.top });
    window.getSelection()?.removeAllRanges();
  }

  async function storageAction(kind: 'save' | 'unsave') {
    setBusy(kind);
    try {
      onSession(kind === 'save' ? await api.savePaper(session.id, paper.id) : await api.unsavePaper(session.id, paper.id));
      flash(kind === 'save' ? 'Saved a copy on this computer.' : 'Removed the saved copy. The PDF loads from the web again.');
    } catch (e: any) {
      flash(e.message);
    } finally {
      setBusy(null);
    }
  }

  const v = pdfViewerRef.current;
  const zoom = (f: number | 'page-width') => {
    if (!v) return;
    if (f === 'page-width') v.currentScaleValue = 'page-width';
    else v.currentScale = Math.min(4, Math.max(0.3, v.currentScale * f));
    setTimeout(drawAll, 0);
  };
  const goBack = () => {
    const c = containerRef.current;
    if (!c || !backStack.length) return;
    c.scrollTop = backStack[backStack.length - 1];
    setBackStack((st) => st.slice(0, -1));
  };

  const fromPaper = hop ? session.papers[hop.fromPaperId] : undefined;

  return (
    <div className="viewer-wrap" ref={wrapRef}>
      <div className="viewer-toolbar">
        <button className="icon-btn" disabled={!backStack.length} onClick={goBack} title="Back to where you were before the last jump inside this paper">
          ← Back
        </button>
        <span className="page-indicator">{pages ? `Page ${page} of ${pages}` : ''}</span>
        <span className="spacer" />
        <button className="icon-btn" onClick={() => zoom(1 / 1.15)} title="Zoom out" aria-label="Zoom out">
          −
        </button>
        <button className="icon-btn" onClick={() => zoom('page-width')} title="Fit to width">
          Fit
        </button>
        <button className="icon-btn" onClick={() => zoom(1.15)} title="Zoom in" aria-label="Zoom in">
          +
        </button>
        <span className="divider" />
        {paper.storage === 'remote' && (
          <button className="btn small" disabled={busy === 'save' || load.status !== 'ready'} onClick={() => storageAction('save')} title="Keep a copy of this PDF on this computer">
            {busy === 'save' ? 'Saving…' : 'Save PDF'}
          </button>
        )}
        {paper.storage === 'saved' && (
          <button className="btn small ghost" disabled={busy === 'unsave'} onClick={() => storageAction('unsave')}>
            Saved · remove copy
          </button>
        )}
        {paper.storage === 'uploaded' && <span className="badge">Uploaded PDF</span>}
        {paper.storage === 'remote' && <span className="badge soft">Live from {hostOf(paper.pdfUrl)}</span>}
      </div>

      {hop && fromPaper && <HopBanner hop={hop} fromPaper={fromPaper} onBack={() => onGoToHopSource(hop)} />}

      <div className="viewer-stage">
        <div ref={containerRef} className="pdf-container" data-testid="pdf-container">
          <div ref={viewerDivRef} className="pdfViewer" />
        </div>
        {load.status === 'loading' && (
          <div className="overlay-center">
            <div className="loader" />
            <p>
              Loading from {paper.storage === 'remote' ? hostOf(paper.pdfUrl) : 'your saved copy'}
              {load.progress != null ? ` · ${Math.round(load.progress * 100)}%` : '…'}
            </p>
          </div>
        )}
        {load.status === 'error' && (
          <div className="overlay-center">
            <p>This PDF could not be opened: {load.message}</p>
            <button className="btn" onClick={() => setReloadKey((k) => k + 1)}>
              Try again
            </button>
          </div>
        )}
        {load.status === 'problem' && <UploadPrompt session={session} paper={paper} problem={load.problem} onSession={onSession} onRetry={() => setReloadKey((k) => k + 1)} />}
      </div>

      {menu && (
        <div className="selection-menu" style={{ left: Math.max(8, menu.left), top: menu.top }} onMouseDown={(e) => e.preventDefault()} data-testid="selection-menu">
          {COLORS.map((c) => (
            <button key={c} className={`swatch rja-${c}`} title={`Highlight in ${c}`} aria-label={`Highlight ${c}`} onClick={() => createHighlight(c)} />
          ))}
          <button className="btn small" onClick={() => createHighlight('yellow', true)}>
            Highlight + note
          </button>
          <button className="btn small ghost" onClick={followSelectionAsCitation} title="Treat the selected marker or reference as a citation and open the cited paper">
            Follow citation
          </button>
        </div>
      )}

      {citation && pdfRef.current && (
        <CitationPanel
          draft={citation}
          session={session}
          viewer={viewer}
          paper={paper}
          wrapRect={wrapRef.current!.getBoundingClientRect()}
          onClose={() => setCitation(null)}
          onJump={
            citation.dest
              ? () => {
                  const d = citation.dest!;
                  setCitation(null);
                  pushBack();
                  linkRef.current && PDFLinkService.prototype.goToDestination.call(linkRef.current, d as any);
                }
              : undefined
          }
          onSession={onSession}
        />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

/**
 * The citation marker as printed. Numbered styles take the number from the bibliography entry
 * ("[13]"); author–year styles take the linked words, widened to whole words.
 */
export function markerFor(under: string, reference: string, pageText: string, start: number, end: number) {
  const num = reference.match(/^\s*\[(\d{1,4})\]/)?.[1] ?? reference.match(/^\s*(\d{1,4})\.\s/)?.[1];
  if (num) return `[${num}]`;
  if (start < 0) return under || undefined;
  let a = start;
  let b = end;
  while (a > 0 && /[\p{L}\p{N}.&'-]/u.test(pageText[a - 1])) a--;
  while (b < pageText.length && /[\p{L}\p{N}]/u.test(pageText[b])) b++;
  const s = pageText.slice(a, b).trim();
  return s.length <= 80 ? s : under || undefined;
}

export function hostOf(url?: string) {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, '') : 'the web';
  } catch {
    return 'the web';
  }
}

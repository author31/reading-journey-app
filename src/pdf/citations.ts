// Work out whether an internal link is a citation, and read the bibliography entry it points to.

import type { PDFDocumentProxy } from 'pdfjs-dist';
import { getPageText, type PageText, type TextItemBox } from './text';

type RefProxy = { num: number; gen: number };
type ExplicitDest = [RefProxy | number, { name: string }, ...(number | null)[]];

const NON_CITATION = /^(section|subsection|subsubsection|paragraph|chapter|part|appendix|figure|table|equation|eq|page|item|hfootnote|footnote|lemma|theorem|thm|algorithm|alg|cor|corollary|def|definition|prop|proposition|remark|example|assumption|claim|fact|line|lstlisting|subfigure|subtable|figure\*|table\*|toc|doc-start|title|abstract)/i;

const destCache = new WeakMap<PDFDocumentProxy, Promise<Map<string, ExplicitDest>>>();
/** All named destinations (PDF.js 6 returns a Map, older versions a plain object). */
const allDests = (pdf: PDFDocumentProxy) => {
  let p = destCache.get(pdf);
  if (!p) {
    p = (pdf.getDestinations() as Promise<unknown>)
      .then((d) => (d instanceof Map ? (d as Map<string, ExplicitDest>) : new Map(Object.entries((d ?? {}) as Record<string, ExplicitDest>))))
      .catch(() => new Map<string, ExplicitDest>());
    destCache.set(pdf, p);
  }
  return p;
};

async function explicitOf(pdf: PDFDocumentProxy, dest: string | unknown[]): Promise<ExplicitDest | null> {
  if (typeof dest === 'string') return (await pdf.getDestination(dest)) as ExplicitDest | null;
  return Array.isArray(dest) ? (dest as ExplicitDest) : null;
}

async function pageIndexOf(pdf: PDFDocumentProxy, ref: RefProxy | number) {
  return typeof ref === 'number' ? ref : pdf.getPageIndex(ref as any);
}

/** Top-left of the destination in PDF coordinates (x may be null). */
function destPoint(e: ExplicitDest, pt: PageText): { x: number | null; y: number | null } {
  const mode = e[1]?.name;
  const v = e.slice(2) as (number | null)[];
  switch (mode) {
    case 'XYZ':
      return { x: v[0] ?? null, y: v[1] ?? null };
    case 'FitH':
    case 'FitBH':
      return { x: null, y: v[0] ?? null };
    case 'FitV':
    case 'FitBV':
      return { x: v[0] ?? null, y: null };
    case 'FitR':
      return { x: v[0] ?? null, y: v[3] ?? null };
    default:
      return { x: null, y: pt.height };
  }
}

const sameRef = (a: RefProxy | number, b: RefProxy | number) =>
  typeof a === 'number' || typeof b === 'number' ? a === b : a.num === b.num && a.gen === b.gen;

export interface ReferenceEntry {
  text: string;
  pageNumber: number;
  /** True when the destination is very likely a bibliography entry. */
  isCitation: boolean;
}

// "[12]" or "12. " (three digits at most, so a year that ends the previous entry is not a label).
const lineX = (line: TextItemBox[]) => Math.min(...line.map((it) => it.x));
const NUMBERED = /^\[\d{1,4}\]|^\d{1,3}\.\s/;
const firstText = (line: TextItemBox[]) => [...line].sort((a, b) => a.x - b.x)[0]?.str.trim() ?? '';

function joinLines(lines: TextItemBox[][]) {
  let out = '';
  for (const line of lines) {
    const s = line
      .sort((a, b) => a.x - b.x)
      .map((i) => i.str)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!s) continue;
    if (out.endsWith('-') && /^[a-z]/.test(s)) out = out.slice(0, -1) + s;
    else out += (out ? ' ' : '') + s;
  }
  return out.replace(/\s+([,.;:])/g, '$1').trim();
}

function groupLines(items: TextItemBox[]) {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: TextItemBox[][] = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last[0].y - it.y) < Math.max(1.5, it.h * 0.45)) last.push(it);
    else lines.push([it]);
  }
  return lines;
}

const looksLikeReference = (s: string) =>
  /\b(1[89]|20)\d{2}[a-z]?\b/.test(s) && (/et al\.|\bIn\b|Proceedings|Proc\.|arXiv|Journal|Conference|Trans\.|pp\.|vol\.|Press|preprint|doi/i.test(s) || (s.match(/,/g)?.length ?? 0) >= 3);

/**
 * The bibliography entry a link destination points to. `hint` is the linked text (such as
 * "He et al., 2016"); it picks the column when the destination gives no x position.
 */
export async function readDestination(pdf: PDFDocumentProxy, dest: string | unknown[], hint = ''): Promise<ReferenceEntry | null> {
  const e = await explicitOf(pdf, dest);
  if (!e) return null;
  const pt = await getPageText(pdf, (await pageIndexOf(pdf, e[0])) + 1);
  const edge = destPoint(e, pt).x == null ? columnEdge(pt) : null;
  if (edge == null) return (await readEntry(pdf, dest, e))?.entry ?? null;
  // Destinations with only a height ("FitH") in a two-column list: read both columns and keep the
  // one whose entry starts at the anchor and matches the linked text.
  const margin = Math.min(...pt.items.filter((it) => it.x < edge - 3).map((it) => it.x));
  const both = await Promise.all([readEntry(pdf, dest, e, margin), readEntry(pdf, dest, e, edge)]);
  const words = [...hint.matchAll(/\p{Lu}[\p{L}'’-]{2,}|\b(?:19|20)\d{2}\b/gu)].map((m) => m[0]).filter((w) => !/^(?:And|The)$/.test(w));
  const score = (r: Awaited<ReturnType<typeof readEntry>>) =>
    !r?.entry.text ? -1 : words.filter((w) => r.entry.text.slice(0, 200).includes(w)).length * 10 + (r.startsAtAnchor ? 2 : 0) + (looksLikeReference(r.entry.text) ? 1 : 0);
  const [a, b] = both.map(score);
  return (b > a ? both[1] : both[0])?.entry ?? null;
}

async function readEntry(pdf: PDFDocumentProxy, dest: string | unknown[], e: ExplicitDest, forceX?: number): Promise<{ entry: ReferenceEntry; startsAtAnchor: boolean } | null> {
  const pageIndex = await pageIndexOf(pdf, e[0]);
  const pt = await getPageText(pdf, pageIndex + 1);
  const p0 = destPoint(e, pt);
  const x = forceX ?? p0.x;
  const y = p0.y;
  const top = y ?? pt.height;
  const name = typeof dest === 'string' ? dest : '';

  // Other bibliography anchors on the same page mark where this entry ends.
  const prefix = name.startsWith('cite.') ? 'cite.' : name.match(/^[a-z]+[.:]/i)?.[0];
  const neighbours: { x: number | null; y: number }[] = [];
  if (prefix) {
    const dests = await allDests(pdf);
    for (const [n, d] of dests) {
      if (n === name || !n.startsWith(prefix) || !d || !sameRef(d[0], e[0])) continue;
      const p = destPoint(d, pt);
      if (p.y != null) neighbours.push({ x: p.x, y: p.y });
    }
  }

  // Column: two-column bibliographies have anchors far apart horizontally.
  const xs = [x, ...neighbours.map((n) => n.x)].filter((v): v is number => v != null);
  const twoCol = forceX != null || xs.some((a) => xs.some((b) => Math.abs(a - b) > pt.width * 0.3));
  let colLeft = 0;
  let colRight = pt.width;
  if (x != null && twoCol) {
    if (x < pt.width / 2) colRight = pt.width / 2 + 4;
    else colLeft = pt.width / 2 - 4;
  }
  const sameCol = (nx: number | null) => nx == null || x == null || !twoCol || nx < pt.width / 2 === x < pt.width / 2;
  // With a forced column the other anchors' columns are unknown, so they can't mark the entry's end.
  const nextY = forceX != null ? -Infinity : Math.max(-Infinity, ...neighbours.filter((n) => n.y < top - 2 && sameCol(n.x)).map((n) => n.y));

  const collect = (topY: number, floorY: number) => {
    const candidates = pt.items.filter((it) => {
      const cx = it.x + Math.min(it.w, 20) / 2;
      return it.y <= topY + 2 && it.y > (Number.isFinite(floorY) ? floorY + 1 : -Infinity) && cx >= colLeft && cx < colRight && (x == null || it.x + it.w > x - 30);
    });
    const lines = groupLines(candidates);
    // Stop at a large vertical gap or at the start of the next numbered entry.
    const kept: TextItemBox[][] = [];
    for (let i = 0; i < lines.length && kept.length < 10; i++) {
      const line = lines[i];
      if (i > 0) {
        const gap = lines[i - 1][0].y - line[0].y;
        const lh = line[0].h || 9;
        if (gap > lh * 2.2) break;
        if (!Number.isFinite(floorY) && NUMBERED.test(firstText(line))) break;
        // Hanging indents: a line back at the entry's left edge starts the next entry.
        if (kept.length >= 2 && lineX(kept[1]) > lineX(kept[0]) + 3 && Math.abs(lineX(line) - lineX(kept[0])) < 1.5) break;
      }
      kept.push(line);
    }
    return kept;
  };
  let kept = collect(top, nextY);
  // Some styles raise each anchor by a line, so the window starts on the previous entry's last line.
  // When a numbered entry starts further down, shift the window to it.
  const startsAt = kept.findIndex((l) => NUMBERED.test(firstText(l)));
  if (startsAt > 0) {
    const delta = kept[0][0].y - kept[startsAt][0].y;
    kept = collect(top - delta, nextY - delta).filter((l, i, all) => i >= all.findIndex((ll) => NUMBERED.test(firstText(ll))));
  }
  // In a numbered list, a window holding only the end of the previous entry means the anchor sits
  // a line or more above its entry: take the next numbered entry below it, at the top of the next
  // column, or at the top of the next page.
  const pageNumbered = groupLines(pt.items).filter((l) => NUMBERED.test(firstText(l))).length >= 3;
  if (pageNumbered && !kept.some((l) => NUMBERED.test(firstText(l)))) {
    const entryFrom = (lines: TextItemBox[][], i: number) => {
      const out = [lines[i]];
      for (let j = i + 1; j < lines.length && out.length < 10 && !NUMBERED.test(firstText(lines[j])); j++) {
        if (lines[j - 1][0].y - lines[j][0].y > (lines[j][0].h || 9) * 2.2) break;
        out.push(lines[j]);
      }
      return out;
    };
    const lh = kept[0]?.[0].h || 10;
    const colLines = groupLines(pt.items.filter((it) => it.x + Math.min(it.w, 20) / 2 >= colLeft && it.x < colRight));
    const below = colLines.findIndex((l) => l[0].y < top + 2 && l[0].y >= top - lh * 4.5 && NUMBERED.test(firstText(l)));
    const restOfColumn = colLines.filter((l) => l[0].y < top - 2 && l[0].y > 40);
    if (below >= 0) kept = entryFrom(colLines, below);
    else if (restOfColumn.length <= 1 && twoCol && x != null && x < pt.width / 2) {
      const right = groupLines(pt.items.filter((it) => it.x >= pt.width / 2 - 4));
      const start = right.findIndex((l) => NUMBERED.test(firstText(l)));
      if (start >= 0 && start <= 1) kept = entryFrom(right, start);
    } else if (restOfColumn.length <= 1 && pageIndex + 2 <= pdf.numPages) {
      const np = await getPageText(pdf, pageIndex + 2);
      const lines = groupLines(twoCol ? np.items.filter((it) => it.x < np.width / 2 - 4) : np.items);
      const start = lines.findIndex((l) => NUMBERED.test(firstText(l)));
      if (start >= 0 && start <= 1) kept = entryFrom(lines, start);
    }
  }
  // An entry that ends a column carries on at the top of the next column.
  if (!Number.isFinite(nextY) && twoCol && x != null && x < pt.width / 2 && kept.length && NUMBERED.test(firstText(kept[0]))) {
    const right = groupLines(pt.items.filter((it) => it.x >= pt.width / 2 - 4));
    const cont: TextItemBox[][] = [];
    for (const line of right) {
      if (NUMBERED.test(firstText(line)) || cont.length >= 4) break;
      cont.push(line);
    }
    if (right.length && cont.length < right.length) kept = [...kept, ...cont];
  }
  let text = joinLines(kept);
  // Drop the tail of the previous entry ("2014. 3, 5 [24] J. Long ...").
  const label = text.search(/(?:^|\s)\[\d{1,4}\]\s/);
  if (label > 0 && !/^\[\d{1,4}\]/.test(text)) text = text.slice(label).trim();
  // Never run into the next numbered entry.
  const next = text.slice(1).search(/\s\[\d{1,4}\]\s/);
  if (/^\[\d{1,4}\]/.test(text) && next >= 0) text = text.slice(0, next + 1).trim();
  const isCitation = name.startsWith('cite.') || name.startsWith('bib') || (!NON_CITATION.test(name) && looksLikeReference(text) && pageIndex + 1 >= Math.ceil(pdf.numPages * 0.4));
  const first = kept[0];
  const startsAtAnchor = !!first && Math.abs(first[0].y - top) < (first[0].h || 10) * 1.2 && (forceX == null || Math.abs(lineX(first) - forceX) < 2);
  return { entry: { text, pageNumber: pageIndex + 1, isCitation }, startsAtAnchor };
}

export function isClearlyNotCitation(dest: string | unknown[]) {
  return typeof dest === 'string' && NON_CITATION.test(dest);
}

/**
 * Find the bibliography entry for a marker such as "[12]" or "Vaswani et al., 2017"
 * when the PDF has no link for it. Scans the back half of the document.
 */
export async function findReferenceByMarker(pdf: PDFDocumentProxy, marker: string): Promise<string | null> {
  const num = marker.match(/^\s*\[?\s*(\d{1,4})\s*[\],]/)?.[1] ?? marker.match(/^\s*\[(\d{1,4})/)?.[1];
  const author = marker.match(/([A-Z][\p{L}'-]+)(?:\s+(?:et al\.?|and|&)\s*[A-Z]?[\p{L}'-]*)?,?\s*\(?((?:1[89]|20)\d{2})[a-z]?/u);
  if (!num && !author) return null;
  const bib = await bibliographyStart(pdf);
  // Read forward from the reference list's heading when there is one, else back from the end.
  const pages = bib
    ? Array.from({ length: pdf.numPages - bib.page + 1 }, (_, k) => bib.page + k)
    : Array.from({ length: pdf.numPages - Math.max(1, Math.floor(pdf.numPages * 0.4)) + 1 }, (_, k) => pdf.numPages - k);
  for (const p of pages) {
    const columns = columnsOf(await getPageText(pdf, p));
    for (let c = 0; c < columns.length; c++) {
      const lines = columns[c];
      for (let i = 0; i < lines.length; i++) {
        if (bib && !inBibliography(bib, p, lines[i][0].x, lines[i][0].y)) continue;
        const first = joinLines([lines[i]]);
        const hit = num
          ? new RegExp(`^\\[${num}\\]\\s|^${num}\\.\\s`).test(first)
          : (first.startsWith(author![1]) || (first.slice(0, 60).includes(author![1]) && (i === 0 || /\.\s*$/.test(joinLines([lines[i - 1]]))))) &&
            joinLines(lines.slice(i, i + 4)).includes(author![2]);
        if (!hit) continue;
        const out: TextItemBox[][] = [lines[i]];
        let j = i + 1;
        const ends = (s: string) => NUMBERED.test(s) || (!num && /^[A-Z][\p{L}'-]+,\s+[A-Z]/u.test(s) && /\b(1[89]|20)\d{2}\b/.test(joinLines(out)));
        const minX = (l: TextItemBox[]) => Math.min(...l.map((it) => it.x));
        const x0 = minX(lines[i]);
        for (; j < lines.length && out.length < 8; j++) {
          const s = joinLines([lines[j]]);
          if (ends(s)) break;
          // Hanging indents: a line back at the entry's left edge starts the next entry.
          if (out.length >= 2 && minX(out[1]) > x0 + 3 && Math.abs(minX(lines[j]) - x0) < 1.5) break;
          if (lines[j - 1][0].y - lines[j][0].y > (lines[j][0].h || 9) * 2.2) break;
          out.push(lines[j]);
        }
        // An entry that ends the left column carries on at the top of the right one.
        if (j === lines.length && c + 1 < columns.length) {
          const next = columns[c + 1];
          const margin = Math.min(...next.map(minX));
          for (const line of next.slice(0, 4)) {
            if (ends(joinLines([line])) || (!num && minX(line) < margin + 1.5)) break;
            out.push(line);
          }
        }
        const text = joinLines(out);
        if (num && !looksLikeReference(text)) continue;
        return text;
      }
    }
  }
  return null;
}

/** The x where the right column starts, when the page is set in two columns. */
function columnEdge(pt: PageText): number | null {
  const mid = pt.width / 2;
  // Many runs start at the same x just right of the middle (the right column's margin).
  const starts = new Map<number, number>();
  for (const it of pt.items) if (it.x > mid - 20 && it.x < mid + 50) starts.set(Math.round(it.x), (starts.get(Math.round(it.x)) ?? 0) + 1);
  const frequent = [...starts].filter(([, n]) => n >= 6).map(([x]) => x);
  return frequent.length ? Math.min(...frequent) : null;
}

/** The page's lines, per column when the page is set in two columns. */
function columnsOf(pt: PageText): TextItemBox[][][] {
  const edge = columnEdge(pt);
  if (edge == null) return [groupLines(pt.items)];
  const left = pt.items.filter((it) => it.x < edge - 3);
  const right = pt.items.filter((it) => it.x >= edge - 3);
  return [groupLines(left), groupLines(right)];
}

// ----- cached lookups for hover previews (one cache per open PDF) -----

const destKey = (dest: string | unknown[]) => (typeof dest === 'string' ? dest : JSON.stringify(dest));
const entryCache = new WeakMap<PDFDocumentProxy, Map<string, Promise<ReferenceEntry | null>>>();
const markerCache = new WeakMap<PDFDocumentProxy, Map<string, Promise<string | null>>>();

function memo<T>(store: WeakMap<PDFDocumentProxy, Map<string, Promise<T>>>, pdf: PDFDocumentProxy, key: string, run: () => Promise<T>) {
  let m = store.get(pdf);
  if (!m) store.set(pdf, (m = new Map()));
  let p = m.get(key);
  if (!p) {
    p = run();
    m.set(key, p);
  }
  return p;
}

/** readDestination, remembered per PDF so hovering the same citation again is instant. */
export function readDestinationCached(pdf: PDFDocumentProxy, dest: string | unknown[], hint = '') {
  return memo(entryCache, pdf, destKey(dest), () => readDestination(pdf, dest, hint).catch(() => null));
}

/** findReferenceByMarker, remembered per PDF. */
export function findReferenceCached(pdf: PDFDocumentProxy, marker: string) {
  return memo(markerCache, pdf, marker, () => findReferenceByMarker(pdf, marker).catch(() => null));
}

const linkedCache = new WeakMap<PDFDocumentProxy, Promise<boolean>>();
/** True when the PDF links its citations to the bibliography (LaTeX hyperref: "cite." destinations). */
export function hasCitationLinks(pdf: PDFDocumentProxy) {
  let p = linkedCache.get(pdf);
  if (!p) {
    p = allDests(pdf).then((d) => [...d.keys()].some((k) => /^(cite\.|bib)/i.test(k)));
    linkedCache.set(pdf, p);
  }
  return p;
}

const bibCache = new WeakMap<PDFDocumentProxy, Promise<BibStart | null>>();
export interface BibStart {
  page: number;
  /** Column the heading is in (0 or 1) and the x where the right column starts, when there are two. */
  col: number;
  edge?: number;
  y: number;
}
/** Where the reference list starts (its heading), so hovering the list itself shows nothing. */
export function bibliographyStart(pdf: PDFDocumentProxy) {
  let p = bibCache.get(pdf);
  if (!p) {
    p = (async () => {
      for (let n = Math.max(1, Math.floor(pdf.numPages * 0.4)); n <= pdf.numPages; n++) {
        const pt = await getPageText(pdf, n);
        const cols = columnsOf(pt);
        for (let c = 0; c < cols.length; c++)
          for (const line of cols[c]) {
            const s = joinLines([line]);
            if (/^(?:[\dIVX]+\.?\s*)?(?:references|bibliography|literature cited|works cited)$/i.test(s))
              return { page: n, col: c, edge: cols.length > 1 ? Math.min(...cols[1].map((l) => Math.min(...l.map((i) => i.x)))) : undefined, y: line[0].y };
          }
      }
      return null;
    })().catch(() => null);
    bibCache.set(pdf, p);
  }
  return p;
}

/** True when a point (PDF coordinates) lies in the reference list, which follows its heading in reading order. */
export function inBibliography(bib: BibStart | null, page: number, x: number, y: number) {
  if (!bib || page < bib.page) return false;
  if (page > bib.page) return true;
  const col = bib.edge != null && x >= bib.edge - 3 ? 1 : 0;
  return col > bib.col || (col === bib.col && y < bib.y + 2);
}

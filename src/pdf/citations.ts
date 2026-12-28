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

const NUMBERED = /^\[\d{1,4}\]|^\d{1,4}\.\s/;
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

export async function readDestination(pdf: PDFDocumentProxy, dest: string | unknown[]): Promise<ReferenceEntry | null> {
  const e = await explicitOf(pdf, dest);
  if (!e) return null;
  const pageIndex = await pageIndexOf(pdf, e[0]);
  const pt = await getPageText(pdf, pageIndex + 1);
  const { x, y } = destPoint(e, pt);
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
  const twoCol = xs.some((a) => xs.some((b) => Math.abs(a - b) > pt.width * 0.3));
  let colLeft = 0;
  let colRight = pt.width;
  if (x != null && twoCol) {
    if (x < pt.width / 2) colRight = pt.width / 2 + 4;
    else colLeft = pt.width / 2 - 4;
  }
  const sameCol = (nx: number | null) => nx == null || x == null || !twoCol || nx < pt.width / 2 === x < pt.width / 2;
  const nextY = Math.max(-Infinity, ...neighbours.filter((n) => n.y < top - 2 && sameCol(n.x)).map((n) => n.y));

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
  // Never run into the next numbered entry.
  const next = text.slice(1).search(/\s\[\d{1,4}\]\s/);
  if (/^\[\d{1,4}\]/.test(text) && next >= 0) text = text.slice(0, next + 1).trim();
  const isCitation = name.startsWith('cite.') || name.startsWith('bib') || (!NON_CITATION.test(name) && looksLikeReference(text) && pageIndex + 1 >= Math.ceil(pdf.numPages * 0.4));
  return { text, pageNumber: pageIndex + 1, isCitation };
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
  const from = Math.max(1, Math.floor(pdf.numPages * 0.4));
  for (let p = pdf.numPages; p >= from; p--) {
    const pt = await getPageText(pdf, p);
    const lines = groupLines(pt.items);
    for (let i = 0; i < lines.length; i++) {
      const first = joinLines([lines[i]]);
      const hit = num
        ? new RegExp(`^\\[${num}\\]|^${num}\\.\\s`).test(first)
        : author
          ? first.startsWith(author[1]) && joinLines(lines.slice(i, i + 4)).includes(author[2])
          : false;
      if (!hit) continue;
      const out: TextItemBox[][] = [lines[i]];
      for (let j = i + 1; j < lines.length && out.length < 8; j++) {
        const s = joinLines([lines[j]]);
        if (/^\[\d{1,4}\]|^\d{1,4}\.\s/.test(s)) break;
        if (lines[j - 1][0].y - lines[j][0].y > (lines[j][0].h || 9) * 2.2) break;
        if (!num && /^[A-Z][\p{L}'-]+,\s+[A-Z]/u.test(s) && /\b(1[89]|20)\d{2}\b/.test(joinLines(out))) break;
        out.push(lines[j]);
      }
      return joinLines(out);
    }
  }
  return null;
}

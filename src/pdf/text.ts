// Page text with positions, used to read the citation marker, its sentence, and bibliography entries.

import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';

export interface TextItemBox {
  str: string;
  /** PDF user-space coordinates (origin bottom-left). */
  x: number;
  y: number; // baseline
  w: number;
  h: number;
  start: number; // offset in the page string
  end: number;
}

export interface PageText {
  pageNumber: number;
  width: number;
  height: number;
  text: string;
  items: TextItemBox[];
}

const cache = new WeakMap<PDFDocumentProxy, Map<number, Promise<PageText>>>();

export function getPageText(pdf: PDFDocumentProxy, pageNumber: number): Promise<PageText> {
  let m = cache.get(pdf);
  if (!m) cache.set(pdf, (m = new Map()));
  let p = m.get(pageNumber);
  if (!p) {
    p = pdf.getPage(pageNumber).then(buildPageText);
    m.set(pageNumber, p);
  }
  return p;
}

async function buildPageText(page: PDFPageProxy): Promise<PageText> {
  const tc = await page.getTextContent();
  const [x0, y0, x1, y1] = page.view;
  const raw = (tc.items as any[])
    .filter((it) => typeof it.str === 'string' && it.str.length && it.transform)
    .map((it) => ({
      str: it.str as string,
      x: it.transform[4] - x0,
      y: it.transform[5] - y0,
      w: it.width as number,
      h: (it.height as number) || Math.hypot(it.transform[2], it.transform[3]) || 8,
      eol: !!it.hasEOL,
    }));
  let text = '';
  const items: TextItemBox[] = [];
  for (let i = 0; i < raw.length; i++) {
    const it = raw[i];
    const prev = raw[i - 1];
    if (prev) {
      const sameLine = Math.abs(prev.y - it.y) < Math.max(2, it.h * 0.4);
      const gap = it.x - (prev.x + prev.w);
      if (!sameLine || prev.eol) {
        if (text.endsWith('-') && /[a-z]$/i.test(text.slice(0, -1))) text = text.slice(0, -1); // re-join hyphenated words
        else if (!text.endsWith(' ')) text += ' ';
      } else if (gap > it.h * 0.15 && !text.endsWith(' ')) text += ' ';
    }
    const start = text.length;
    text += it.str;
    items.push({ str: it.str, x: it.x, y: it.y, w: it.w, h: it.h, start, end: text.length });
  }
  return { pageNumber: page.pageNumber, width: x1 - x0, height: y1 - y0, text, items };
}

/** Text under a rectangle given in page fractions (0..1, origin top-left). */
export function textInRect(pt: PageText, r: { x: number; y: number; w: number; h: number }) {
  const left = r.x * pt.width;
  const right = (r.x + r.w) * pt.width;
  const top = pt.height - r.y * pt.height;
  const bottom = pt.height - (r.y + r.h) * pt.height;
  let s = Infinity;
  let e = -1;
  let out = '';
  const cy = (top + bottom) / 2;
  for (const it of pt.items) {
    // Keep only the line the rectangle is centred on (link boxes often overlap the lines above and below).
    const itCenter = it.y + it.h * 0.35;
    if (Math.abs(itCenter - cy) > Math.max(it.h * 0.55, 1.5)) continue;
    if (it.x > right + 1 || it.x + it.w < left - 1) continue;
    // Pick the characters whose centre falls inside the rectangle, using real glyph widths
    // (a serif font scaled to the run's width) rather than equal-width characters.
    const n = it.str.length;
    const edges = charEdges(it.str, it.w);
    let a = -1;
    let b = -1;
    for (let k = 0; k < n; k++) {
      const cx = it.x + (edges[k] + edges[k + 1]) / 2;
      const cw = edges[k + 1] - edges[k];
      if (cx >= left - cw * 0.3 && cx <= right + cw * 0.3) {
        if (a < 0) a = k;
        b = k + 1;
      }
    }
    if (a < 0) continue;
    out += (out && !out.endsWith(' ') ? ' ' : '') + it.str.slice(a, b);
    s = Math.min(s, it.start + a);
    e = Math.max(e, it.start + b);
  }
  return { text: out.trim(), start: s === Infinity ? -1 : s, end: e };
}

let measureCtx: CanvasRenderingContext2D | null | undefined;

/** x offsets of each character boundary within a text run of total width w. */
function charEdges(str: string, w: number): number[] {
  if (measureCtx === undefined) {
    try {
      measureCtx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
      if (measureCtx) measureCtx.font = '20px "Times New Roman", Times, serif';
    } catch {
      measureCtx = null;
    }
  }
  const edges = [0];
  if (!measureCtx) {
    for (let k = 1; k <= str.length; k++) edges.push((w * k) / str.length);
    return edges;
  }
  const total = measureCtx.measureText(str).width || 1;
  for (let k = 1; k <= str.length; k++) edges.push((measureCtx.measureText(str.slice(0, k)).width / total) * w);
  return edges;
}

/**
 * Move a rough marker position onto the nearest bracketed citation that contains the given
 * reference number, e.g. "[35, 2, 5]" for number 2. Returns the original range when none is near.
 */
export function snapToNumberedMarker(text: string, start: number, end: number, num: string) {
  if (start < 0) return { start, end };
  const from = Math.max(0, start - 60);
  const window = text.slice(from, Math.min(text.length, end + 60));
  const re = /\[[^\[\]]{1,60}\]/g;
  let best: { start: number; end: number; d: number } | null = null;
  for (let m; (m = re.exec(window)); ) {
    if (!new RegExp(`(^|[^\\d])${num}([^\\d]|$)`).test(m[0].slice(1, -1)) && !rangeHas(m[0], Number(num))) continue;
    const s = from + m.index;
    const d = Math.abs(s - start);
    if (!best || d < best.d) best = { start: s, end: s + m[0].length, d };
  }
  return best ? { start: best.start, end: best.end } : { start, end };
}

/**
 * For author–year styles, find "Peters et al., 2018a" or "Radford et al. (2018)" near the click,
 * using the first author and year from the bibliography entry.
 */
export function authorYearMarker(text: string, start: number, end: number, reference: string) {
  if (start < 0) return null;
  const ref = reference.replace(/^\s*(\[[^\]]{1,12}\]|\d{1,3}\.)\s*/, '');
  // A year, not the start of an arXiv id ("1803.07728") or a DOI.
  const year = ref.match(/(?<![\d./:–-])(?:19|20)\d{2}[a-z]?(?![\d]|\.\d)/)?.[0];
  const apa = ref.match(/^([\p{Lu}][\p{L}'’-]+(?:\s[\p{Lu}][\p{L}'’-]+)?),\s+[\p{Lu}]\./u)?.[1];
  const first = ref.split(/,|\sand\s|\.\s/)[0].trim().split(/\s+/);
  const surname = (apa ?? first[first.length - 1] ?? '').replace(/[^\p{L}'’-]/gu, '');
  if (!year || surname.length < 2) return null;
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // PDFs often extract "Hénaff" as "H´enaff": let accented letters match either way.
  const name = [...surname]
    .map((ch) => {
      const base = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
      return base && base !== ch ? `(?:${esc(ch)}|[´\`¨˜ˆ^~]\\s?${esc(base)}|${esc(base)}[\u0300-\u036f]?)` : esc(ch);
    })
    .join('');
  const re = new RegExp(`${name}(?:\\s+(?:et\\s+al\\.?|and\\s+[\\p{L}'’-]+|&\\s+[\\p{L}'’-]+))?,?\\s*\\(?${esc(year)}\\)?`, 'gu');
  const from = Math.max(0, start - 120);
  const window = text.slice(from, Math.min(text.length, end + 80));
  let best: { start: number; end: number; text: string; d: number } | null = null;
  for (let m; (m = re.exec(window)); ) {
    const s0 = from + m.index;
    const e0 = s0 + m[0].length;
    const d = start >= s0 && start <= e0 ? 0 : Math.min(Math.abs(s0 - start), Math.abs(e0 - start));
    if (!best || d < best.d) best = { start: s0, end: e0, text: m[0].includes('(') ? m[0] : m[0].replace(/\)$/, ''), d };
  }
  return best && best.d < 60 ? best : null;
}

function rangeHas(group: string, n: number) {
  for (const m of group.matchAll(/(\d+)\s*[–-]\s*(\d+)/g)) if (n >= Number(m[1]) && n <= Number(m[2])) return true;
  return false;
}

const ABBREV = /\b(?:et al|e\.g|i\.e|cf|Fig|Figs|Eq|Eqs|Sec|Secs|Tab|Ref|Refs|vs|resp|approx|Thm|Lem|Def|Prop|Cor|No|Vol|pp|Ch|App|al)\.$/i;

/** The sentence around [start, end) in the page text, plus the previous one when it is short. */
export function sentenceAround(text: string, start: number, end: number, maxLen = 700) {
  if (start < 0) return '';
  const isBoundary = (i: number) => {
    // A boundary sits after ". " that is not an abbreviation or an initial.
    if (!/[.!?]/.test(text[i]) || !/\s/.test(text[i + 1] ?? ' ')) return false;
    const before = text.slice(Math.max(0, i - 8), i + 1);
    if (ABBREV.test(before)) return false;
    if (/(^|\s)[A-Z]\.$/.test(before)) return false;
    if (/\d\.$/.test(before) && /^\s\d/.test(text.slice(i + 1, i + 3))) return false;
    return true;
  };
  let a = start;
  while (a > 0 && !isBoundary(a - 1)) a--;
  let b = end;
  while (b < text.length && !isBoundary(b)) b++;
  b = Math.min(text.length, b + 1);
  if (b - a < 80 && a > 0) {
    let a2 = a - 2;
    while (a2 > 0 && !isBoundary(a2 - 1)) a2--;
    a = a2 < 0 ? 0 : a2;
  }
  let s = text.slice(a, b).trim();
  if (s.length > maxLen) {
    const rel = start - a;
    const from = Math.max(0, rel - maxLen / 2);
    s = (from > 0 ? '…' : '') + s.slice(from, from + maxLen).trim() + '…';
  }
  return s;
}

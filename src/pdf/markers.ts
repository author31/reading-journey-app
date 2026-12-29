// Recognise in-text citation markers ("[12]", "[3–5, 9]", "Peters et al., 2018") in page text.
// Pure functions with no imports, so they can be unit-tested outside the browser.

/** The destination a PDF.js link points to, read back from its href ("#cite.x", or an escaped JSON array). */
export function destFromHref(href: string | null | undefined): string | unknown[] | null {
  if (!href || !href.startsWith('#') || href.length < 2) return null;
  let s: string;
  try {
    s = unescape(href.slice(1)); // PDF.js writes the hash with escape()
  } catch {
    return null;
  }
  if (s.startsWith('[')) {
    try {
      const v = JSON.parse(s);
      return Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  }
  return s;
}

const RANGE = /^(\d{1,4})\s*[–—-]\s*(\d{1,4})$/;

/** "3–5, 9" → [3, 4, 5, 9]. Null when the text is not a list of reference numbers. */
export function expandNumbers(inner: string): number[] | null {
  const parts = inner
    .split(/[,;]/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  const out: number[] = [];
  for (const p of parts) {
    const r = p.match(RANGE);
    if (r) {
      const a = Number(r[1]);
      const b = Number(r[2]);
      if (b <= a || b - a > 40) return null;
      for (let k = a; k <= b; k++) out.push(k);
    } else if (/^\d{1,4}$/.test(p)) out.push(Number(p));
    else return null;
  }
  if (out.some((n) => n < 1)) return null; // "[0, 1]" is an interval, not a citation
  return out;
}

export interface NumberGroup {
  start: number;
  end: number;
  text: string;
  numbers: number[];
  /** The numbers under the pointer: one number, a whole range, or the whole group when on a bracket or comma. */
  hovered: number[];
}

/** The bracketed numeric citation around a character offset of the page text. */
export function numberGroupAt(text: string, offset: number): NumberGroup | null {
  if (offset < 0 || offset >= text.length) return null;
  const open = text.lastIndexOf('[', offset);
  if (open < 0 || offset - open > 60 || text.slice(open, offset).includes(']')) return null;
  const close = text.indexOf(']', open);
  if (close < 0 || close < offset || close - open > 62) return null;
  const inner = text.slice(open + 1, close);
  const numbers = expandNumbers(inner);
  if (!numbers) return null;
  let hovered = numbers;
  const rel = offset - open - 1;
  // On a number or a range's dash: that number or range. On a bracket, comma or space: the whole group.
  if (/[\d–—-]/.test(text[offset])) for (const m of inner.matchAll(/[^,;]+/g)) {
    const a = m.index!;
    if (rel >= a && rel < a + m[0].length && m[0].trim()) {
      hovered = expandNumbers(m[0]) ?? numbers;
      break;
    }
  }
  return { start: open, end: close + 1, text: text.slice(open, close + 1), numbers, hovered };
}

/**
 * The numbers a linked reference number stands for. Compressed ranges such as "[3–5]" link only
 * 3 and 5, so either end gives the whole range; anything else gives just the number.
 */
export function linkedNumbers(text: string, start: number, end: number, num: number): number[] {
  if (start < 0) return [num];
  const from = Math.max(0, start - 60);
  const window = text.slice(from, Math.min(text.length, end + 60));
  // IEEE style puts each end in its own brackets: "[3]–[5]".
  for (const m of window.matchAll(/\[(\d{1,4})\]\s*[–—-]\s*\[(\d{1,4})\]/g)) {
    const s = from + m.index!;
    const near = start >= s - 2 && start <= s + m[0].length;
    if (near && (Number(m[1]) === num || Number(m[2]) === num)) return expandNumbers(`${m[1]}–${m[2]}`) ?? [num];
  }
  let best: { inner: string; d: number } | null = null;
  for (const m of window.matchAll(/\[([^\[\]]{1,60})\]/g)) {
    const nums = expandNumbers(m[1]);
    if (!nums?.includes(num)) continue;
    const s = from + m.index!;
    const d = start >= s && start <= s + m[0].length ? 0 : Math.min(Math.abs(s - start), Math.abs(s + m[0].length - end));
    if (!best || d < best.d) best = { inner: m[1], d };
  }
  if (!best) return [num];
  for (const piece of best.inner.split(/[,;]/)) {
    const r = piece.trim().match(RANGE);
    if (r && (Number(r[1]) === num || Number(r[2]) === num)) return expandNumbers(piece.trim()) ?? [num];
  }
  return [num];
}

/** "[3–5]" style label for a list of numbers. */
export function numbersLabel(nums: number[]) {
  if (nums.length === 1) return `[${nums[0]}]`;
  const contiguous = nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
  return contiguous ? `[${nums[0]}–${nums[nums.length - 1]}]` : `[${nums.join(', ')}]`;
}

const NOT_AUTHORS = new Set(['In', 'On', 'At', 'By', 'For', 'From', 'Since', 'Until', 'Before', 'After', 'During', 'The', 'This', 'Our', 'We', 'Table', 'Figure', 'Fig', 'Section', 'Sec', 'Appendix', 'Eq', 'Equation', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'Spring', 'Summer', 'Fall', 'Winter']);
const NAME = `\\p{Lu}[\\p{L}'’-]+`;
const AUTHOR_YEAR = new RegExp(`(${NAME})(?:\\s+(?:et\\s+al\\.?|and\\s+${NAME}|&\\s+${NAME}))?(?:,\\s*|\\s+\\(\\s*|\\s+)((?:19|20)\\d{2}[a-z]?)\\b\\)?`, 'gu');

/** An author–year citation ("Peters et al., 2018a", "Ba and Hinton (2016)") around a character offset. */
export function authorYearAt(text: string, offset: number): { start: number; end: number; marker: string; surname: string; year: string } | null {
  if (offset < 0 || offset >= text.length) return null;
  const from = Math.max(0, offset - 90);
  const window = text.slice(from, Math.min(text.length, offset + 90));
  for (const m of window.matchAll(AUTHOR_YEAR)) {
    const s = from + m.index!;
    const e = s + m[0].length;
    if (offset < s || offset >= e) continue;
    if (NOT_AUTHORS.has(m[1])) return null;
    return { start: s, end: e, marker: m[0].replace(/\)$/, m[0].includes('(') ? ')' : ''), surname: m[1], year: m[2] };
  }
  return null;
}

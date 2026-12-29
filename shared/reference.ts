// Read the parts of a bibliography entry (label, authors, title, venue, year, identifiers).
// Pure functions, shared by the server's lookups and the browser's citation previews.

import { findArxivId, findDoi } from './ids.ts';

export function stripMarker(ref: string) {
  return ref.replace(/^\s*(\[[^\]]{1,12}\]|\(\d{1,4}\)|\d{1,3}[.)])\s*/, '').trim();
}

/** Best guess at the title inside a free-form reference string. */
// "Surname, I. I." author lists (APA, ICML, Springer): "He, K., Zhang, X., and Sun, J." or "Hinton, G.E.:"
const SURNAME = String.raw`(?:(?:van|von|der|de|den|da|del|di|du|le|la)\s)*\p{Lu}[\p{L}'’-]+(?:[\s-]\p{Lu}[\p{L}'’-]+){0,3}`;
const INITIAL_RUN = String.raw`(?:\p{L}\.\s?-?){1,5}`;
const NAME_LIST = new RegExp(
  String.raw`^(?:${SURNAME},\s${INITIAL_RUN}(?:,\s(?:and\s)?|\s?and\s|,?\s&\s))*${SURNAME},\s${INITIAL_RUN}(?:,?\s*et\s+al\.)?`,
  'u',
);

/** The "Surname, I." author list that opens a reference, if it opens with one. */
export function surnameFirstAuthors(ref: string) {
  const m = ref.match(NAME_LIST);
  return m && m[0].length >= 6 ? m[0] : null;
}

export function guessTitle(reference: string): string {
  const ref = stripMarker(reference.replace(/\s+/g, ' ').replace(/(\w)- (\w)/g, '$1$2'));
  const quoted = ref.match(/[“"‘']([^”"’']{12,300})[”"’']/);
  if (quoted) return quoted[1].replace(/[,.]$/, '').trim();
  const list = surnameFirstAuthors(ref);
  if (list) {
    const rest = ref.slice(list.length).replace(/^[\s.:,]+/, '').replace(/^\(?(?:19|20)\d{2}[a-z]?\)?[.,:]?\s*/, '');
    const title = rest.split(/\.\s+|\?\s+|\.$/)[0]?.trim();
    if (title && title.split(/\s+/).length >= 1 && title.length >= 4) return title.replace(/[,.]$/, '');
  }
  // Protect initials ("A. Vaswani", "G. E. Hinton") and common abbreviations from the sentence split.
  const protectedRef = ref
    .replace(/\b([A-Z])\.(?=\s|-|,)/g, '$1§')
    .replace(/\b(et al)\.(?=\s*[(,;\d]|\s*$)/gi, '$1§')
    .replace(/\b(vs|Proc|Conf|Int|Vol|no|pp|Jr|eds?|Inc)\./gi, '$1§');
  const parts = protectedRef
    .split(/\.\s+|\?\s+/)
    .map((p) => p.replace(/§/g, '.').trim())
    .filter(Boolean);
  const looksLikeAuthors = (p: string) =>
    /\bet al\b/i.test(p) ||
    // Only capitalised name words joined by "and", "&" or commas: "Sepp Hochreiter and Jürgen Schmidhuber".
    (/(,|\band\b|&)/.test(p) && p.split(/\s+/).length <= 40 && p.split(/[\s,]+/).filter(Boolean).every((w) => /^(and|&|von|van|der|de|la|du|di|da|le)$/.test(w) || /^\p{Lu}[\p{L}'’.-]*$/u.test(w))) ||
    /(^|,\s*|and\s+)[A-Z]\.\s?[A-Z]?\.?\s?[A-Z][a-z]+/.test(p) ||
    (p.split(',').length >= 3 && p.split(' ').length / p.split(',').length < 4.5) ||
    /^[A-Z][a-z]+,\s[A-Z]\./.test(p) ||
    (/\band\s+\p{Lu}\p{Ll}+\s+\p{Lu}/u.test(p) && p.split(' ').length < 12 && !/:/.test(p));
  const looksLikeVenue = (p: string) =>
    /^(in|proc|proceedings|advances|journal|arxiv|corr|ieee|acm|springer|transactions|preprint|available|url|http|vol|pp|technical report)\b/i.test(p) ||
    /^\(?\d{4}[a-z]?\)?$/.test(p);
  let started = false;
  for (const p of parts) {
    if (!started && looksLikeAuthors(p)) {
      started = true;
      continue;
    }
    started = true;
    if (looksLikeVenue(p)) continue;
    const words = p.split(/\s+/).length;
    if (words >= 2 && p.length >= 8) return p.replace(/^\(\d{4}[a-z]?\)\s*/, '').replace(/[,.]$/, '');
  }
  return parts.sort((a, b) => b.length - a.length)[0] ?? ref;
}

export interface ParsedReference {
  /** The entry's own label, such as "12" for "[12]" or "12." */
  label?: string;
  authors: string[];
  /** True when the entry itself shortens the author list with "et al." */
  etAl?: boolean;
  title: string;
  venue?: string;
  year?: string;
  arxivId?: string;
  doi?: string;
}

// A year that is not part of an arXiv id ("2010.11929"), a DOI ("...CVPR.2016.90") or a page range.
const YEAR = /(?<![\d./:–-])((?:19|20)\d{2})[a-z]?(?![\d]|\.\d)/g;
const INITIALS = /^(?:\p{Lu}[\p{Ll}]?\.?\s?-?\s?){1,4}$/u;

function splitAuthors(part: string) {
  let s = part
    .replace(/\(?\b(?:19|20)\d{2}[a-z]?\)?[.,]?\s*$/, '')
    .replace(/[\s,:;]+$/, '')
    .replace(/(?<!\b\p{Lu})\.$/u, '')
    .trim();
  let etAl = false;
  s = s.replace(/,?\s*et\s+al\.?$/i, () => {
    etAl = true;
    return '';
  });
  const pieces = s
    .split(/\s*,\s*(?:and\s+|&\s*)?|\s+and\s+|\s*&\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  // "Vaswani, A., Shazeer, N." splits into surname / initials pairs: put them back together.
  const authors: string[] = [];
  for (const p of pieces) {
    const last = authors[authors.length - 1];
    if (last && INITIALS.test(p) && !INITIALS.test(last) && !last.includes(' ')) authors[authors.length - 1] = `${p.replace(/\s+$/, '')} ${last}`;
    else authors.push(p);
  }
  return { authors: authors.filter((a) => a.length > 1 && a.length < 80), etAl };
}

function cleanVenue(rest: string, year?: string) {
  let v = rest.replace(/^[\s.,;:?!"”’)]+/, '');
  if (year) {
    // Cut at the last mention of the year ("In 2006 IEEE Conference …, 2006").
    const all = [...v.matchAll(new RegExp(`\\(?\\b${year}[a-z]?\\b`, 'g'))];
    const at = all.length ? all[all.length - 1].index! : -1;
    if (at > 0) v = v.slice(0, at);
  }
  v = v
    .replace(/\b(?:https?:\/\/|doi:|URL\b)\S*.*$/i, '')
    .replace(/,?\s*(?:pp?\.|pages)\s*[\d–-]+.*$/i, '')
    .replace(/^In:?\s+/i, '')
    .replace(/^.{0,200}?\b(?:editors?|eds?\.)\s*,\s*/i, '')
    .replace(/[\s.,;:(]+$/, '')
    .trim();
  if (/^arXiv(?: preprint)?(?: arXiv)?\s*:?\s*(?:abs\/)?[\d.]+/i.test(v) || /^(?:CoRR|arXiv)\b/i.test(v)) return 'arXiv preprint';
  return v.length >= 2 ? v.slice(0, 160) : undefined;
}

/** Split a free-form bibliography entry into its parts. Anything not found is left out. */
export function parseReference(text: string): ParsedReference {
  const clean = text.replace(/\s+/g, ' ').trim();
  const label = clean.match(/^\[([^\]]{1,12})\]/)?.[1] ?? clean.match(/^(\d{1,3})[.)]\s/)?.[1];
  const body = stripMarker(clean).replace(/(\p{Ll})- (\p{Ll})/gu, '$1$2');
  const title = guessTitle(clean).replace(/,\s*(?:19|20)\d{2}[a-z]?$/, '');
  const ti = title ? body.indexOf(title) : -1;
  const before = ti > 0 ? body.slice(0, ti) : '';
  const after = ti >= 0 ? body.slice(ti + title.length) : '';
  const yearBefore = [...before.matchAll(YEAR)].pop()?.[1];
  const yearAfter = [...after.matchAll(YEAR)].pop()?.[1];
  const year = yearBefore ?? yearAfter ?? [...body.matchAll(YEAR)].pop()?.[1];
  const list = surnameFirstAuthors(body);
  const { authors, etAl } = list
    ? {
        authors: [...list.matchAll(new RegExp(`(${SURNAME}),\\s(${INITIAL_RUN})`, 'gu'))].map((m) => `${m[2].trim()} ${m[1]}`),
        etAl: /et\s+al\.?$/.test(list),
      }
    : splitAuthors(before.replace(/[“"‘]\s*$/, ''));
  return {
    label,
    authors,
    etAl: etAl || undefined,
    title,
    venue: cleanVenue(after, yearBefore ? undefined : yearAfter),
    year,
    arxivId: findArxivId(clean),
    doi: findDoi(clean),
  };
}

/** "A. Vaswani, N. Shazeer, N. Parmar et al." */
export function shortAuthors(authors: string[], etAl?: boolean, max = 3) {
  if (!authors.length) return '';
  const shown = authors.slice(0, max).join(', ');
  return authors.length > max || etAl ? `${shown} et al.` : shown;
}

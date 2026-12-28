// Resolve a bibliography entry (or a typed query) to the cited paper and a PDF link.

import type { Candidate, PaperRef, ResolveRequest, ResolveResponse } from '../shared/types.ts';
import { HttpError } from './http.ts';
import { arxivFromDoi, findArxivId, findDoi } from './ids.ts';
import * as md from './metadata.ts';

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'for', 'in', 'on', 'to', 'with', 'by', 'via', 'from', 'at', 'is', 'are']);

export function normalize(s: string) {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ﬁ/g, 'fi')
    .replace(/ﬂ/g, 'fl')
    .replace(/(\w)-\s+(\w)/g, '$1$2') // words hyphenated across lines
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function tokens(s: string) {
  return normalize(s)
    .split(' ')
    .filter((w) => w && !STOP.has(w));
}

/** Share of the candidate title's words that appear in the reference text. */
export function titleCoverage(title: string, reference: string) {
  const t = tokens(title);
  if (!t.length) return 0;
  const refNorm = ' ' + normalize(reference) + ' ';
  const refJoined = refNorm.replace(/ /g, '');
  // Hyphens at line ends ("short- term") make word matching unreliable; a whole-title match settles it.
  if (t.length >= 2 && refJoined.includes(normalize(title).replace(/ /g, ''))) return 1;
  let hit = 0;
  for (const w of t) if (refNorm.includes(' ' + w + ' ') || (w.length > 5 && refJoined.includes(w))) hit++;
  const cover = hit / t.length;
  // Penalise very short titles that match by chance.
  return t.length <= 2 ? cover * 0.8 : cover;
}

export function stripMarker(ref: string) {
  return ref.replace(/^\s*(\[[^\]]{1,12}\]|\(\d{1,4}\)|\d{1,4}[.)])\s*/, '').trim();
}

/** Best guess at the title inside a free-form reference string. */
export function guessTitle(reference: string): string {
  const ref = stripMarker(reference.replace(/\s+/g, ' ').replace(/(\w)- (\w)/g, '$1$2'));
  const quoted = ref.match(/[“"‘']([^”"’']{12,300})[”"’']/);
  if (quoted) return quoted[1].replace(/[,.]$/, '').trim();
  // Protect initials ("A. Vaswani", "G. E. Hinton") and common abbreviations from the sentence split.
  const protectedRef = ref
    .replace(/\b([A-Z])\.(?=\s|-|,)/g, '$1§')
    .replace(/\b(et al|vs|Proc|Conf|Int|Vol|no|pp|Jr|eds?|Inc)\./gi, '$1§');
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

function key(p: PaperRef) {
  return p.arxivId ? `arxiv:${p.arxivId.toLowerCase()}` : p.doi ? `doi:${p.doi.toLowerCase()}` : `t:${normalize(p.title)}`;
}

function yearIn(reference: string, year?: number) {
  return !!year && new RegExp(`\\b${year}\\b`).test(reference);
}

function score(p: PaperRef, reference: string) {
  const cover = titleCoverage(p.title, reference);
  return Math.min(0.95, cover * 0.85 + (yearIn(reference, p.year) ? 0.1 : 0));
}

type Attempt<T> = { name: string; run: () => Promise<T> };

async function attempt<T>(a: Attempt<T>, unavailable: Set<string>): Promise<T | undefined> {
  try {
    return await a.run();
  } catch (err) {
    if (!(err instanceof HttpError && err.status === 404)) unavailable.add(a.name);
    return undefined;
  }
}

/** Fill in a PDF link and arXiv id from other services when the first hit lacks them. */
async function enrich(c: Candidate, unavailable: Set<string>): Promise<Candidate> {
  if (c.pdfUrl && c.arxivId) return c;
  if (c.doi) {
    const arxivId = c.arxivId ?? arxivFromDoi(c.doi);
    if (arxivId) return { ...c, arxivId, pdfUrl: `https://arxiv.org/pdf/${arxivId}` };
    const s2 = await attempt({ name: 'Semantic Scholar', run: () => md.s2Paper(`DOI:${c.doi}`) }, unavailable);
    if (s2?.arxivId || s2?.pdfUrl) return { ...c, arxivId: s2.arxivId ?? c.arxivId, pdfUrl: s2.pdfUrl ?? c.pdfUrl };
    const oa = await attempt({ name: 'OpenAlex', run: () => md.openAlexByDoi(c.doi!) }, unavailable);
    if (oa?.arxivId || oa?.pdfUrl) return { ...c, arxivId: oa.arxivId ?? c.arxivId, pdfUrl: oa.pdfUrl ?? c.pdfUrl };
  }
  return c;
}

export async function resolveReference(req: ResolveRequest): Promise<ResolveResponse> {
  const unavailable = new Set<string>();
  const reference = (req.query?.trim() || req.referenceText || '').replace(/\s+/g, ' ').trim();
  if (!reference) return { candidates: [], unavailable: [] };

  // 1. Identifiers printed in the reference win outright.
  const arxivId = findArxivId(reference);
  if (arxivId) {
    const hit = await attempt({ name: 'arXiv', run: () => md.arxivById(arxivId) }, unavailable);
    const c: Candidate = hit
      ? { ...hit, confidence: 0.98, via: 'arXiv id in the reference' }
      : { title: guessTitle(reference), authors: [], arxivId, landingUrl: `https://arxiv.org/abs/${arxivId}`, pdfUrl: `https://arxiv.org/pdf/${arxivId}`, confidence: 0.9, via: 'arXiv id in the reference' };
    return { candidates: [c], unavailable: [...unavailable] };
  }
  const doi = findDoi(reference);
  if (doi) {
    const hit =
      (await attempt({ name: 'Crossref', run: () => md.crossrefByDoi(doi) }, unavailable)) ??
      (await attempt({ name: 'OpenAlex', run: () => md.openAlexByDoi(doi) }, unavailable));
    const base: Candidate = hit
      ? { ...hit, doi, confidence: 0.97, via: 'DOI in the reference' }
      : { title: guessTitle(reference), authors: [], doi, landingUrl: `https://doi.org/${doi}`, confidence: 0.85, via: 'DOI in the reference' };
    return { candidates: [await enrich(base, unavailable)], unavailable: [...unavailable] };
  }

  const title = req.query?.trim() ? reference : guessTitle(reference);
  const found = new Map<string, Candidate>();
  const add = (p: PaperRef | undefined, via: string, bonus = 0) => {
    if (!p?.title) return;
    const conf = Math.min(0.96, score(p, reference) + bonus);
    if (conf < 0.45) return;
    const k = key(p);
    const prev = found.get(k);
    if (!prev || prev.confidence < conf) found.set(k, { ...prev, ...p, confidence: conf, via: prev && prev.via !== via ? `${prev.via} + ${via}` : via });
  };

  // 2. The citing paper's own reference list (most reliable when the source is indexed).
  const src = req.source;
  const srcId = src?.arxivId ? `arXiv:${src.arxivId}` : src?.doi ? `DOI:${src.doi}` : undefined;

  // 3. Title and bibliographic searches, all at once.
  await Promise.all([
    srcId &&
      attempt({ name: 'Semantic Scholar', run: () => md.s2References(srcId) }, unavailable).then((refs) => {
        for (const r of refs ?? []) if (titleCoverage(r.title, reference) >= 0.85) add(r, "the citing paper's reference list", 0.08);
      }),
    attempt({ name: 'Semantic Scholar', run: () => md.s2Match(title) }, unavailable).then((p) => add(p, 'Semantic Scholar')),
    attempt({ name: 'Crossref', run: () => md.crossrefSearch(reference) }, unavailable).then((items) => items?.forEach((p) => add(p, 'Crossref'))),
    attempt({ name: 'OpenAlex', run: () => md.openAlexSearch(title) }, unavailable).then((items) => items?.forEach((p) => add(p, 'OpenAlex'))),
    attempt({ name: 'arXiv', run: () => md.arxivSearchTitle(title) }, unavailable).then((items) => items?.forEach((p) => add(p, 'arXiv search'))),
  ]);

  const ranked = [...found.values()].sort((a, b) => b.confidence - a.confidence).slice(0, 5);
  if (ranked[0]) ranked[0] = await enrich(ranked[0], unavailable);
  return { candidates: ranked, unavailable: [...unavailable] };
}

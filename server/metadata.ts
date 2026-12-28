// Clients for free public metadata services: arXiv, Crossref, Semantic Scholar, OpenAlex.
// Only reference text, titles and identifiers are sent.

import type { PaperRef } from '../shared/types.ts';
import { getJson, getText } from './http.ts';
import { arxivAbs, arxivFromDoi, arxivPdf } from './ids.ts';

const S2 = 'https://api.semanticscholar.org/graph/v1';
const S2_FIELDS = 'title,authors,year,venue,externalIds,openAccessPdf';

function decodeEntities(s: string) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');
}

const clean = (s?: string) => (s ? decodeEntities(s).replace(/\s+/g, ' ').trim() : '');

// ---------- arXiv ----------

export function parseArxivAtom(xml: string): PaperRef[] {
  const out: PaperRef[] = [];
  for (const entry of xml.split('<entry>').slice(1)) {
    const tag = (name: string) => entry.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1];
    const idUrl = clean(tag('id'));
    const idMatch = idUrl.match(/arxiv\.org\/abs\/(.+?)(v\d+)?$/);
    if (!idMatch) continue;
    const arxivId = idMatch[1];
    const authors = [...entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/g)].map((m) => clean(m[1]));
    const published = clean(tag('published'));
    out.push({
      title: clean(tag('title')),
      authors,
      year: published ? Number(published.slice(0, 4)) : undefined,
      arxivId,
      doi: clean(tag('arxiv:doi')) || undefined,
      venue: clean(tag('arxiv:journal_ref')) || 'arXiv',
      landingUrl: arxivAbs(arxivId),
      pdfUrl: arxivPdf(arxivId),
    });
  }
  return out;
}

/** Metadata from the arXiv abs page's citation_* meta tags (used if the API is unreachable). */
export function parseArxivAbsPage(html: string, arxivId: string): PaperRef | undefined {
  const metas = [...html.matchAll(/<meta\s+name="(citation_[a-z_]+)"\s+content="([^"]*)"/g)];
  const get = (n: string) => metas.filter((m) => m[1] === n).map((m) => clean(m[2]));
  const title = get('citation_title')[0];
  if (!title) return undefined;
  const authors = get('citation_author').map((a) => {
    const [last, first] = a.split(',').map((x) => x.trim());
    return first ? `${first} ${last}` : a;
  });
  const date = get('citation_date')[0] || get('citation_online_date')[0];
  return {
    title,
    authors,
    year: date ? Number(date.slice(0, 4)) : undefined,
    arxivId,
    doi: get('citation_doi')[0],
    venue: 'arXiv',
    landingUrl: arxivAbs(arxivId),
    pdfUrl: arxivPdf(arxivId),
  };
}

export async function arxivById(id: string): Promise<PaperRef | undefined> {
  try {
    const xml = await getText(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id)}&max_results=1`);
    const hit = parseArxivAtom(xml)[0];
    if (hit?.title) return hit;
  } catch {
    /* fall through to the abs page */
  }
  try {
    return parseArxivAbsPage(await getText(arxivAbs(id)), id);
  } catch {
    return undefined;
  }
}

export async function arxivSearchTitle(title: string): Promise<PaperRef[]> {
  const words = title
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2)
    .slice(0, 12);
  if (!words.length) return [];
  const q = words.map((w) => `ti:${w}`).join('+AND+');
  const xml = await getText(`https://export.arxiv.org/api/query?search_query=${encodeURIComponent(q).replace(/%2B/g, '+')}&max_results=5`);
  return parseArxivAtom(xml);
}

// ---------- Crossref ----------

function fromCrossref(item: any): PaperRef {
  const doi: string | undefined = item.DOI;
  const year = item.issued?.['date-parts']?.[0]?.[0] ?? item.published?.['date-parts']?.[0]?.[0];
  const pdf = (item.link ?? []).find((l: any) => l['content-type'] === 'application/pdf' && l['intended-application'] !== 'text-mining')?.URL;
  const arxivId = arxivFromDoi(doi);
  return {
    title: clean(Array.isArray(item.title) ? item.title[0] : item.title),
    authors: (item.author ?? []).map((a: any) => clean([a.given, a.family].filter(Boolean).join(' ') || a.name)),
    year: year ? Number(year) : undefined,
    venue: clean(item['container-title']?.[0]) || undefined,
    doi,
    arxivId,
    landingUrl: doi ? `https://doi.org/${doi}` : item.URL,
    pdfUrl: arxivId ? arxivPdf(arxivId) : pdf,
  };
}

export async function crossrefByDoi(doi: string): Promise<PaperRef | undefined> {
  const res = await getJson(`https://api.crossref.org/works/${encodeURIComponent(doi)}`);
  return res?.message ? fromCrossref(res.message) : undefined;
}

export async function crossrefSearch(reference: string): Promise<(PaperRef & { score: number })[]> {
  const res = await getJson(`https://api.crossref.org/works?rows=5&query.bibliographic=${encodeURIComponent(reference.slice(0, 500))}`);
  return (res?.message?.items ?? []).map((it: any) => ({ ...fromCrossref(it), score: it.score ?? 0 }));
}

// ---------- Semantic Scholar ----------

export function fromS2(p: any): PaperRef | undefined {
  if (!p?.title) return undefined;
  const ext = p.externalIds ?? {};
  const arxivId: string | undefined = ext.ArXiv;
  const doi: string | undefined = ext.DOI;
  return {
    title: clean(p.title),
    authors: (p.authors ?? []).map((a: any) => clean(a.name)),
    year: p.year ?? undefined,
    venue: p.venue || undefined,
    arxivId,
    doi,
    landingUrl: arxivId ? arxivAbs(arxivId) : doi ? `https://doi.org/${doi}` : p.paperId ? `https://www.semanticscholar.org/paper/${p.paperId}` : undefined,
    pdfUrl: arxivId ? arxivPdf(arxivId) : p.openAccessPdf?.url || undefined,
  };
}

export async function s2Paper(id: string): Promise<PaperRef | undefined> {
  return fromS2(await getJson(`${S2}/paper/${encodeURIComponent(id)}?fields=${S2_FIELDS}`));
}

export async function s2Match(title: string): Promise<PaperRef | undefined> {
  const res = await getJson(`${S2}/paper/search/match?query=${encodeURIComponent(title.slice(0, 300))}&fields=${S2_FIELDS}`);
  return fromS2(res?.data?.[0]);
}

/** The reference list of the citing paper, as Semantic Scholar knows it. */
export async function s2References(sourceId: string): Promise<PaperRef[]> {
  const res = await getJson(`${S2}/paper/${encodeURIComponent(sourceId)}/references?fields=${S2_FIELDS}&limit=1000`);
  return (res?.data ?? []).map((r: any) => fromS2(r.citedPaper)).filter(Boolean) as PaperRef[];
}

// ---------- OpenAlex ----------

function fromOpenAlex(w: any): PaperRef | undefined {
  if (!w?.title && !w?.display_name) return undefined;
  const doi = w.doi ? String(w.doi).replace(/^https?:\/\/doi\.org\//, '') : undefined;
  const arxivLoc = (w.locations ?? []).find((l: any) => /arxiv\.org/.test(l.landing_page_url ?? ''));
  const arxivId = arxivFromDoi(doi) ?? arxivLoc?.landing_page_url?.match(/arxiv\.org\/abs\/([^v?#]+(?:\.\d+)?)/)?.[1];
  return {
    title: clean(w.title ?? w.display_name),
    authors: (w.authorships ?? []).map((a: any) => clean(a.author?.display_name)),
    year: w.publication_year ?? undefined,
    venue: w.primary_location?.source?.display_name ?? undefined,
    doi,
    arxivId,
    landingUrl: arxivId ? arxivAbs(arxivId) : doi ? `https://doi.org/${doi}` : w.primary_location?.landing_page_url,
    pdfUrl: arxivId ? arxivPdf(arxivId) : w.best_oa_location?.pdf_url ?? w.open_access?.oa_url ?? undefined,
  };
}

export async function openAlexByDoi(doi: string): Promise<PaperRef | undefined> {
  return fromOpenAlex(await getJson(`https://api.openalex.org/works/doi:${encodeURIComponent(doi)}`));
}

export async function openAlexSearch(query: string): Promise<PaperRef[]> {
  const res = await getJson(`https://api.openalex.org/works?per-page=5&search=${encodeURIComponent(query.slice(0, 300))}`);
  return (res?.results ?? []).map(fromOpenAlex).filter(Boolean) as PaperRef[];
}

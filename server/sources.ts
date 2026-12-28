// Turn a paper link the user pasted into metadata and a PDF URL to render remotely.

import type { PaperRef } from '../shared/types.ts';
import { arxivAbs, arxivFromDoi, arxivPdf, findArxivId, findDoi } from './ids.ts';
import * as md from './metadata.ts';

export interface ParsedSource {
  kind: 'arxiv' | 'doi' | 'openreview' | 'acl' | 'pdf' | 'url';
  arxivId?: string;
  doi?: string;
  pdfUrl?: string;
  landingUrl?: string;
}

export function parseSource(input: string): ParsedSource | undefined {
  const raw = input.trim();
  if (!raw) return undefined;
  // Bare arXiv ids: "1706.03762", "arXiv:1706.03762v5", "hep-th/9901001"
  const bare = raw.match(/^(?:arxiv:\s*)?(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?$/i);
  if (bare) return { kind: 'arxiv', arxivId: bare[1], pdfUrl: arxivPdf(bare[1]), landingUrl: arxivAbs(bare[1]) };
  // Bare DOI or doi: prefix
  const bareDoi = raw.match(/^(?:doi:\s*)?(10\.\d{4,9}\/\S+)$/i);
  if (bareDoi) return fromDoi(bareDoi[1]);

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return undefined;
  }
  const host = url.hostname.replace(/^www\./, '');
  if (/(^|\.)arxiv\.org$/.test(host)) {
    const id = findArxivId(url.href);
    if (id) return { kind: 'arxiv', arxivId: id, pdfUrl: arxivPdf(id), landingUrl: arxivAbs(id) };
  }
  if (host === 'doi.org' || host === 'dx.doi.org') {
    const doi = findDoi(decodeURIComponent(url.pathname.slice(1)));
    if (doi) return fromDoi(doi);
  }
  if (host === 'openreview.net') {
    const id = url.searchParams.get('id');
    if (id) return { kind: 'openreview', pdfUrl: `https://openreview.net/pdf?id=${id}`, landingUrl: `https://openreview.net/forum?id=${id}` };
  }
  if (host === 'aclanthology.org') {
    const slug = url.pathname.replace(/^\/|\/$/g, '').replace(/\.pdf$/, '');
    if (slug) return { kind: 'acl', pdfUrl: `https://aclanthology.org/${slug}.pdf`, landingUrl: `https://aclanthology.org/${slug}/`, doi: undefined };
  }
  if (/\.pdf$/i.test(url.pathname) || /\/pdf\//.test(url.pathname)) return { kind: 'pdf', pdfUrl: url.href, landingUrl: url.href };
  const doiInUrl = findDoi(decodeURIComponent(url.pathname));
  if (doiInUrl) return { ...fromDoi(doiInUrl), landingUrl: url.href };
  return { kind: 'url', pdfUrl: url.href, landingUrl: url.href };
}

function fromDoi(doi: string): ParsedSource {
  const arxivId = arxivFromDoi(doi);
  if (arxivId) return { kind: 'arxiv', arxivId, doi, pdfUrl: arxivPdf(arxivId), landingUrl: arxivAbs(arxivId) };
  return { kind: 'doi', doi, landingUrl: `https://doi.org/${doi}` };
}

/** Look up metadata for a source. Never throws: unknown sources still render if the PDF loads. */
export async function describeSource(input: string): Promise<PaperRef | undefined> {
  const src = parseSource(input);
  if (!src) return undefined;
  const base: PaperRef = { title: '', authors: [], arxivId: src.arxivId, doi: src.doi, pdfUrl: src.pdfUrl, landingUrl: src.landingUrl };
  try {
    if (src.arxivId) {
      const hit = await md.arxivById(src.arxivId);
      return hit ? { ...base, ...hit, pdfUrl: src.pdfUrl } : base;
    }
    if (src.doi) {
      const tries: (() => Promise<PaperRef | undefined>)[] = [
        () => md.s2Paper(`DOI:${src.doi}`),
        () => md.openAlexByDoi(src.doi!),
        () => md.crossrefByDoi(src.doi!),
      ];
      let merged: PaperRef = { ...base };
      for (const t of tries) {
        const hit = await t().catch(() => undefined);
        if (!hit) continue;
        merged = {
          ...merged,
          title: merged.title || hit.title,
          authors: merged.authors.length ? merged.authors : hit.authors,
          year: merged.year ?? hit.year,
          venue: merged.venue ?? hit.venue,
          arxivId: merged.arxivId ?? hit.arxivId,
          pdfUrl: merged.pdfUrl ?? hit.pdfUrl,
        };
        if (merged.title && merged.pdfUrl) break;
      }
      if (merged.arxivId && !merged.pdfUrl) merged.pdfUrl = arxivPdf(merged.arxivId);
      // Last resort: try the DOI link itself; the PDF check will ask for an upload if it is a web page.
      if (!merged.pdfUrl) merged.pdfUrl = `https://doi.org/${src.doi}`;
      return merged;
    }
  } catch {
    /* fall back to the bare source */
  }
  return base;
}

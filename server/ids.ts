// Recognise paper identifiers in links and in reference strings.

const NEW_ARXIV = /(?<![\d.])(\d{2})(0[1-9]|1[0-2])\.(\d{4,5})(v\d+)?(?![\d])/;
const OLD_ARXIV = /\b([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?\b/;

/** arXiv id in a string, without version. Bare new-style ids count only next to an arXiv cue. */
export function findArxivId(text: string): string | undefined {
  // PDFs often break "1706.03762" as "1706. 03762" or "arXiv: 1706.03762".
  const t = text.replace(/\s+/g, ' ').replace(/(\d{4})\. (\d{4,5})\b/g, '$1.$2');
  if (!/arxiv|abs\//i.test(t)) return undefined;
  const ID = `(\\d{4}\\.\\d{4,5}|[a-z-]+(?:\\.[A-Z]{2})?\\/\\d{7})`;
  const patterns = [
    new RegExp(`arxiv\\.org\\/(?:abs|pdf|html)\\/${ID}`, 'i'),
    new RegExp(`arxiv(?:\\s*preprint)?(?:\\s*e-prints?)?[\\s,:]*(?:arxiv\\s*:)?\\s*(?:abs\\/)?${ID}`, 'i'),
    new RegExp(`abs\\/${ID}`, 'i'),
  ];
  for (const re of patterns) {
    const m = t.match(re);
    if (m && (/^\d{4}\./.test(m[1]) ? validNew(m[1]) : OLD_ARXIV.test(m[1]))) return m[1];
  }
  const old = t.match(OLD_ARXIV);
  if (old) return old[1];
  const bare = t.match(NEW_ARXIV);
  if (bare) {
    const id = `${bare[1]}${bare[2]}.${bare[3]}`;
    if (validNew(id)) return id;
  }
  return undefined;
}

function validNew(id: string) {
  const m = id.match(/^(\d{2})(\d{2})\.(\d{4,5})$/);
  if (!m) return false;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return false;
  // 5-digit sequence numbers started in 2015.
  return m[3].length === 4 || Number(m[1]) >= 15;
}

function stripVersion(id: string) {
  return id.replace(/v\d+$/, '');
}

/** DOI in a string, trailing punctuation removed. */
export function findDoi(text: string): string | undefined {
  // Rejoin DOIs that were broken over lines in the PDF.
  const t = text.replace(/(10\.\d{4,9}\/\S*?)-\s+(\S)/g, '$1-$2');
  const m = t.match(/\b(10\.\d{4,9}\/[^\s"<>{}]+)/);
  if (!m) return undefined;
  return m[1].replace(/[.,;:\]]+$/, '').replace(/\)+$/, (p) => (m[1].includes('(') ? p : ''));
}

export function arxivFromDoi(doi?: string) {
  const m = doi?.match(/^10\.48550\/arxiv\.(.+)$/i);
  return m ? stripVersion(m[1]) : undefined;
}

export const arxivPdf = (id: string) => `https://arxiv.org/pdf/${id}`;
export const arxivAbs = (id: string) => `https://arxiv.org/abs/${id}`;

// Types shared by the server and the browser app.

/** Where the PDF bytes come from. */
export type Storage =
  | 'remote' // rendered straight from the paper's web source, nothing kept on disk
  | 'saved' // the user asked to keep a copy on disk
  | 'uploaded' // the user uploaded the file (source needed sign-in or could not be rendered)
  | 'none'; // no PDF yet: waiting for an upload or a working link

export interface Paper {
  id: string;
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  arxivId?: string;
  doi?: string;
  /** Human page for the paper (arXiv abs page, DOI link, publisher page). */
  landingUrl?: string;
  /** Direct PDF URL used for remote rendering. */
  pdfUrl?: string;
  storage: Storage;
  fileName?: string;
  addedAt: string;
}

/** A rectangle on a page, in fractions (0..1) of the page box, so it survives zoom. */
export interface PageRect {
  page: number; // 1-based
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Note {
  id: string;
  text: string;
  createdAt: string;
  updatedAt?: string;
}

export interface Highlight {
  id: string;
  paperId: string;
  page: number;
  rects: PageRect[];
  text: string;
  color: HighlightColor;
  createdAt: string;
  /** Every note lives under a highlight. */
  notes: Note[];
}

export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple';

export interface Hop {
  id: string;
  fromPaperId: string;
  toPaperId: string;
  fromViewerId?: string;
  toViewerId?: string;
  /** Page in the citing paper where the citation was followed. */
  page: number;
  /** Where the citation marker sits in the citing paper. */
  anchorRects: PageRect[];
  /** The citation marker as printed, e.g. "[12]" or "Vaswani et al., 2017". */
  marker?: string;
  /** The sentence(s) of the citing paper around the citation. */
  context: string;
  /** The bibliography entry the citation points to. */
  referenceText: string;
  /** How the cited paper was found, e.g. "arXiv id in reference". */
  resolvedVia?: string;
  createdAt: string;
}

export interface Viewer {
  id: string;
  paperId: string;
  /** Set when this viewer was opened by following a citation. */
  hopId?: string;
  openedAt: string;
  lastPage?: number;
  lastScroll?: number;
}

export interface Session {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  rootPaperId: string;
  papers: Record<string, Paper>;
  highlights: Highlight[];
  hops: Hop[];
  viewers: Viewer[];
  activeViewerId?: string;
  /** Free-standing notes written on the trace map. Missing in sessions made before map notes existed. */
  mapNotes?: MapNote[];
  /** Connections drawn by hand on the trace map. */
  mapLinks?: MapLink[];
}

/**
 * A note placed on the trace map. Its position is an offset from the paper card it sits
 * next to, so it stays beside that paper when the automatic layout moves the cards.
 */
export interface MapNote {
  id: string;
  text: string;
  color: HighlightColor;
  /** Paper the offset is measured from; without one, dx/dy are plain map coordinates. */
  anchorPaperId?: string;
  dx: number;
  dy: number;
  createdAt: string;
  updatedAt?: string;
}

export type MapItemKind = 'paper' | 'note';

export interface MapEndpoint {
  kind: MapItemKind;
  id: string;
}

/** A connection the user drew between two items on the trace map (papers or map notes). */
export interface MapLink {
  id: string;
  from: MapEndpoint;
  to: MapEndpoint;
  label?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  paperCount: number;
  hopCount: number;
  noteCount: number;
  /** Notes written on the trace map (counted separately from highlight notes). */
  mapNoteCount?: number;
  rootTitle: string;
}

/** Paper metadata a source link or a citation resolved to. */
export interface PaperRef {
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  arxivId?: string;
  doi?: string;
  landingUrl?: string;
  pdfUrl?: string;
}

export interface Candidate extends PaperRef {
  /** 0..1 */
  confidence: number;
  via: string;
}

export interface ResolveRequest {
  referenceText: string;
  marker?: string;
  /** Free-text query typed by the user instead of the extracted reference. */
  query?: string;
  source?: { arxivId?: string; doi?: string; title?: string };
}

export interface ResolveResponse {
  candidates: Candidate[];
  /** Services that could not be reached, so the user knows the search was partial. */
  unavailable: string[];
}

export type PdfProblem = 'auth' | 'not_pdf' | 'unreachable' | 'no_url' | 'too_large';

export interface PdfError {
  error: 'needs_upload';
  reason: PdfProblem;
  detail: string;
  landingUrl?: string;
}

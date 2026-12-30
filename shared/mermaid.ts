// Export a reading session as a Mermaid flowchart: papers, citation hops, highlight notes,
// map notes and the connections drawn by hand.

import type { HighlightColor, Hop, MapEndpoint, Session } from './types.ts';

/** Papers numbered in the order they joined the journey, starting at 1. */
export function paperOrder(session: Pick<Session, 'rootPaperId' | 'hops' | 'papers'>): Map<string, number> {
  const order = new Map<string, number>([[session.rootPaperId, 1]]);
  const add = (id: string) => {
    if (!order.has(id)) order.set(id, order.size + 1);
  };
  for (const h of [...session.hops].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    add(h.fromPaperId);
    add(h.toPaperId);
  }
  Object.keys(session.papers).forEach(add);
  return order;
}

const code = (c: string) => `#${c.codePointAt(0)};`;

/** User text for a quoted Mermaid label: characters Mermaid, Markdown or HTML would act on become character codes. */
export function mermaidText(text: string) {
  return text
    .trim()
    .split(/\r\n|\r|\n/)
    .map((line) =>
      line
        .replace(/[\t ]+/g, ' ')
        .trim()
        .replace(/[#&<>"`%$*_~\\]|:(?=\S)|^[-+=](?=[\s=-])|(?<=^\d+)[.)](?=\s|$)/g, code),
    )
    .join('<br/>');
}

function clip(text: string, max: number) {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max).trimEnd()}…` : t;
}

const CLASSES: Record<HighlightColor, string> = {
  yellow: 'fill:#fff6c4,stroke:#ecd66b,color:#222',
  green: 'fill:#e3f6df,stroke:#9ed293,color:#222',
  blue: 'fill:#e1eeff,stroke:#95bdf5,color:#222',
  pink: 'fill:#ffe4ee,stroke:#f2a3c0,color:#222',
  purple: 'fill:#efe6ff,stroke:#c2a6f0,color:#222',
};

/** Notes are exported in full; quotes and citation sentences are shortened to keep the diagram readable. */
export function sessionToMermaid(session: Session): string {
  const out = ['flowchart LR'];
  const nodeOf = new Map<string, string>();
  const key = (e: MapEndpoint) => `${e.kind}:${e.id}`;
  const label = (...lines: (string | undefined)[]) => `"${lines.filter(Boolean).map((l) => mermaidText(l!)).join('<br/>')}"`;

  out.push('', '  %% Papers');
  const papers = [...paperOrder(session)].filter(([id]) => session.papers[id]);
  for (const [id, n] of papers) {
    const p = session.papers[id];
    nodeOf.set(key({ kind: 'paper', id }), `p${n}`);
    const authors = p.authors[0] ? p.authors[0] + (p.authors.length > 1 ? ' et al.' : '') : '';
    const source = p.arxivId ? `arXiv ${p.arxivId}` : p.doi ? `DOI ${p.doi}` : undefined;
    out.push(`  p${n}[${label(`(${n}) ${p.title || 'Untitled'}`, [authors, p.year].filter(Boolean).join(' · '), source)}]:::${id === session.rootPaperId ? 'start' : 'paper'}`);
  }

  const pairs = new Map<string, Hop[]>();
  for (const h of session.hops) {
    const from = nodeOf.get(`paper:${h.fromPaperId}`);
    const to = nodeOf.get(`paper:${h.toPaperId}`);
    if (!from || !to) continue;
    const k = `${from} ${to}`;
    pairs.set(k, [...(pairs.get(k) ?? []), h]);
  }
  if (pairs.size) out.push('', '  %% Citations followed');
  for (const [k, hops] of pairs) {
    const [from, to] = k.split(' ');
    const lines = hops.map((h) => `${h.marker || 'cites'}, p. ${h.page}${h.context ? ` “${clip(h.context, 160)}”` : ''}`);
    out.push(`  ${from} -->|${label(...lines)}| ${to}`);
  }

  const noted = session.highlights.filter((h) => h.notes.length && nodeOf.has(`paper:${h.paperId}`));
  if (noted.length) out.push('', '  %% Highlight notes');
  noted.forEach((h, i) => {
    out.push(`  h${i + 1}(${label(`“${clip(h.text, 200)}” p. ${h.page}`, ...h.notes.map((n) => `✎ ${n.text.trim()}`))}):::${h.color}`);
    out.push(`  ${nodeOf.get(`paper:${h.paperId}`)} -.- h${i + 1}`);
  });

  const mapNotes = session.mapNotes ?? [];
  if (mapNotes.length) out.push('', '  %% Map notes');
  mapNotes.forEach((n, i) => {
    nodeOf.set(key({ kind: 'note', id: n.id }), `n${i + 1}`);
    out.push(`  n${i + 1}(${label(n.text.trim() || 'Empty note')}):::${n.color}`);
  });

  const links = (session.mapLinks ?? []).filter((l) => nodeOf.has(key(l.from)) && nodeOf.has(key(l.to)));
  if (links.length) out.push('', '  %% Connections');
  for (const l of links) out.push(`  ${nodeOf.get(key(l.from))} ==>${l.label?.trim() ? `|${label(l.label)}|` : ''} ${nodeOf.get(key(l.to))}`);

  out.push('', '  classDef paper fill:#ffffff,stroke:#8a8a94,color:#222', '  classDef start fill:#eeedff,stroke:#4f46e5,stroke-width:2px,color:#222');
  const used = new Set([...noted, ...mapNotes].map((x) => x.color));
  for (const [c, style] of Object.entries(CLASSES)) if (used.has(c as HighlightColor)) out.push(`  classDef ${c} ${style}`);
  return out.join('\n') + '\n';
}

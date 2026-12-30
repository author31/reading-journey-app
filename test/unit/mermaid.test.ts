import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mermaidText, sessionToMermaid } from '../../shared/mermaid.ts';
import type { Paper, Session } from '../../shared/types.ts';

const t = (n: number) => `2026-01-01T00:00:0${n}Z`;
const paper = (id: string, title: string, more: Partial<Paper> = {}): Paper => ({ id, title, authors: [], storage: 'remote', addedAt: t(0), ...more });
const rects = [{ page: 2, x: 0, y: 0, w: 1, h: 1 }];

const session: Session = {
  id: 's',
  title: 'Journey',
  createdAt: t(0),
  updatedAt: t(0),
  rootPaperId: 'a',
  papers: {
    c: paper('c', 'Added by hand'),
    a: paper('a', 'Attention "Is" All', { authors: ['Vaswani', 'Shazeer'], year: 2017, arxivId: '1706.03762' }),
    b: paper('b', 'Layer Normalization'),
  },
  hops: [
    { id: 'x', fromPaperId: 'a', toPaperId: 'b', page: 3, anchorRects: [], marker: '[1]', context: 'followed by layer normalization [1].', referenceText: '', createdAt: t(1) },
    { id: 'y', fromPaperId: 'a', toPaperId: 'b', page: 5, anchorRects: [], context: '', referenceText: '', createdAt: t(2) },
  ],
  highlights: [
    { id: 'h', paperId: 'b', page: 2, rects, text: 'batch size', color: 'green', createdAt: t(1), notes: [{ id: 'n1', text: 'first\nline two', createdAt: t(1) }, { id: 'n2', text: 'second', createdAt: t(1) }] },
    { id: 'i', paperId: 'b', page: 2, rects, text: 'no note here', color: 'pink', createdAt: t(1), notes: [] },
  ],
  viewers: [],
  mapNotes: [{ id: 'm', text: 'Pre-LN?', color: 'blue', dx: 0, dy: 0, createdAt: t(1) }],
  mapLinks: [
    { id: 'l', from: { kind: 'note', id: 'm' }, to: { kind: 'paper', id: 'c' }, label: 'see | also', createdAt: t(1) },
    { id: 'k', from: { kind: 'paper', id: 'c' }, to: { kind: 'paper', id: 'a' }, createdAt: t(1) },
    { id: 'gone', from: { kind: 'paper', id: 'c' }, to: { kind: 'note', id: 'deleted' }, createdAt: t(1) },
  ],
};

test('exports papers, citations, highlight notes, map notes and connections', () => {
  const lines = sessionToMermaid(session).split('\n').map((l) => l.trim());
  assert.equal(lines[0], 'flowchart LR');
  for (const l of [
    'p1["(1) Attention #34;Is#34; All<br/>Vaswani et al. · 2017<br/>arXiv 1706.03762"]:::start',
    'p2["(2) Layer Normalization"]:::paper',
    'p3["(3) Added by hand"]:::paper',
    'p1 -->|"[1], p. 3 “followed by layer normalization [1].”<br/>cites, p. 5"| p2',
    'h1("“batch size” p. 2<br/>✎ first<br/>line two<br/>✎ second"):::green',
    'p2 -.- h1',
    'n1("Pre-LN?"):::blue',
    'n1 ==>|"see | also"| p3',
    'p3 ==> p1',
  ]) assert.ok(lines.includes(l), l);
  assert.ok(!lines.some((l) => l.includes('no note here') || l.includes('undefined')));
});

test('text that Mermaid would act on is escaped', () => {
  assert.equal(mermaidText('a "b" <i> #1 %%{init}'), 'a #34;b#34; #60;i#62; #35;1 #37;#37;{init}');
  assert.equal(mermaidText('1. one\n- two\r\n`x_y`'), '1#46; one<br/>#45; two<br/>#96;x#95;y#96;');
  assert.equal(mermaidText('https://x.org style: a'), 'https#58;//x.org style: a');
});

test('sessions saved before map notes existed still export', () => {
  const { mapNotes: _n, mapLinks: _l, ...old } = session;
  assert.match(sessionToMermaid(old), /p1 -->/);
});

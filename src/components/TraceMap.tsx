import { useMemo, useState } from 'react';
import dagre from '@dagrejs/dagre';
import { BaseEdge, Background, Controls, EdgeLabelRenderer, getBezierPath, Handle, MarkerType, MiniMap, Position, ReactFlow, type Edge, type EdgeProps, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { Hop, Paper, Session } from '../../shared/types';
import { MarkedContext } from './HopBanner';
import { plural } from '../util';

type PaperNodeData = {
  paper: Paper;
  isRoot: boolean;
  isActive: boolean;
  highlights: number;
  notes: { quote: string; text: string; color: string }[];
  showNotes: boolean;
  order: number;
};

const NODE_W = 300;

function PaperNode({ data, selected }: NodeProps<Node<PaperNodeData>>) {
  const p = data.paper;
  const shown = data.showNotes ? data.notes.slice(0, 4) : [];
  return (
    <div className={`map-node${data.isRoot ? ' root' : ''}${data.isActive ? ' active' : ''}${selected ? ' selected' : ''}`} style={{ width: NODE_W }} data-testid="map-node">
      <Handle type="target" position={Position.Left} />
      <div className="map-node-head">
        <span className="order">{data.order}</span>
        {data.isRoot && <span className="tag">start</span>}
        {p.storage === 'none' && <span className="tag weak">needs PDF</span>}
      </div>
      <div className="map-title">{p.title || 'Untitled'}</div>
      <div className="map-meta">{[p.authors[0] ? p.authors[0] + (p.authors.length > 1 ? ' et al.' : '') : '', p.year].filter(Boolean).join(' · ')}</div>
      <div className="map-counts">
        {data.highlights} highlight{data.highlights === 1 ? '' : 's'} · {data.notes.length} note{data.notes.length === 1 ? '' : 's'}
      </div>
      {shown.length > 0 && (
        <ul className="map-notes">
          {shown.map((n, i) => (
            <li key={i}>
              <span className={`dot rja-${n.color}`} />
              <span className="q">“{n.quote.slice(0, 60)}{n.quote.length > 60 ? '…' : ''}”</span>
              <span className="n">{n.text.slice(0, 120)}{n.text.length > 120 ? '…' : ''}</span>
            </li>
          ))}
          {data.notes.length > shown.length && <li className="muted small">+{data.notes.length - shown.length} more</li>}
        </ul>
      )}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes = { paper: PaperNode };

type HopEdgeData = { hops: Hop[]; showContext: boolean; selected: boolean; onSelect: () => void };

/** An arrow labelled with the citation marker and, optionally, the sentence it was cited in. */
function HopEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, data }: EdgeProps<Edge<HopEdgeData>>) {
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const hops = data?.hops ?? [];
  const first = hops[0];
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} className={data?.selected ? 'edge-selected' : undefined} />
      <EdgeLabelRenderer>
        <div
          className={`edge-label nodrag nopan${data?.selected ? ' selected' : ''}${data?.showContext ? ' wide' : ''}`}
          style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          onClick={data?.onSelect}
          data-testid="edge-label"
        >
          <span className="edge-marker">{hops.map((h) => h.marker || 'cites').join(', ')}</span>
          {data?.showContext && first?.context && (
            <span className="edge-context">
              “<MarkedContext context={trimAround(first.context, first.marker, 110)} marker={first.marker} />”{hops.length > 1 ? ` +${hops.length - 1} more` : ''}
            </span>
          )}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

const edgeTypes = { hop: HopEdge };

/** Shorten a context to about n characters, keeping the marker in view. */
function trimAround(text: string, marker: string | undefined, n: number) {
  if (text.length <= n) return text;
  const i = marker ? Math.max(0, text.indexOf(marker)) : 0;
  const from = Math.max(0, Math.min(i - Math.floor(n * 0.6), text.length - n));
  return (from > 0 ? '…' : '') + text.slice(from, from + n).trim() + (from + n < text.length ? '…' : '');
}

function estimateHeight(d: PaperNodeData) {
  const titleLines = Math.min(3, Math.ceil((d.paper.title || 'x').length / 34));
  let h = 78 + titleLines * 19;
  if (d.showNotes) h += Math.min(4, d.notes.length) * 46 + (d.notes.length > 4 ? 18 : 0) + (d.notes.length ? 8 : 0);
  return h;
}

interface Props {
  session: Session;
  activePaperId?: string;
  onOpenPaper: (paperId: string) => void;
  onOpenHop: (hop: Hop, side: 'from' | 'to') => void;
}

type Selection = { kind: 'paper'; id: string } | { kind: 'edge'; from: string; to: string } | null;

export function TraceMap({ session, activePaperId, onOpenPaper, onOpenHop }: Props) {
  const [showNotes, setShowNotes] = useState(true);
  const [showContext, setShowContext] = useState(true);
  const [sel, setSel] = useState<Selection>(null);

  const { nodes, edges } = useMemo(() => {
    // Order papers by when they joined the journey.
    const order = new Map<string, number>();
    order.set(session.rootPaperId, 1);
    for (const h of [...session.hops].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      if (!order.has(h.fromPaperId)) order.set(h.fromPaperId, order.size + 1);
      if (!order.has(h.toPaperId)) order.set(h.toPaperId, order.size + 1);
    }
    for (const id of Object.keys(session.papers)) if (!order.has(id)) order.set(id, order.size + 1);

    const data = new Map<string, PaperNodeData>();
    for (const p of Object.values(session.papers)) {
      const hls = session.highlights.filter((h) => h.paperId === p.id);
      data.set(p.id, {
        paper: p,
        isRoot: p.id === session.rootPaperId,
        isActive: p.id === activePaperId,
        highlights: hls.length,
        notes: hls.flatMap((h) => h.notes.map((n) => ({ quote: h.text, text: n.text, color: h.color }))),
        showNotes,
        order: order.get(p.id)!,
      });
    }

    const pairs = new Map<string, Hop[]>();
    for (const h of session.hops) {
      const k = `${h.fromPaperId}>${h.toPaperId}`;
      pairs.set(k, [...(pairs.get(k) ?? []), h]);
    }

    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: 'LR', nodesep: showContext ? 60 : 36, ranksep: showContext ? 300 : 150, marginx: 20, marginy: 20 });
    g.setDefaultEdgeLabel(() => ({}));
    for (const [id, d] of data) g.setNode(id, { width: NODE_W, height: estimateHeight(d) });
    for (const k of pairs.keys()) {
      const [a, b] = k.split('>');
      if (a !== b) g.setEdge(a, b);
    }
    dagre.layout(g);

    const nodes: Node<PaperNodeData>[] = [...data].map(([id, d]) => {
      const n = g.node(id);
      return { id, type: 'paper', position: { x: n.x - NODE_W / 2, y: n.y - n.height / 2 }, data: d, selected: sel?.kind === 'paper' && sel.id === id };
    });
    const latest = session.hops.reduce<Hop | undefined>((m, h) => (!m || h.createdAt > m.createdAt ? h : m), undefined);
    const edges: Edge[] = [...pairs].map(([k, hops]) => {
      const [from, to] = k.split('>');
      const isSel = sel?.kind === 'edge' && sel.from === from && sel.to === to;
      return {
        id: k,
        source: from,
        target: to,
        type: 'hop',
        animated: !!latest && hops.includes(latest),
        markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
        data: { hops, showContext, selected: isSel, onSelect: () => setSel({ kind: 'edge', from, to }) },
      };
    });
    return { nodes, edges };
  }, [session, activePaperId, showNotes, showContext, sel]);

  const panel = (() => {
    if (!sel) return null;
    if (sel.kind === 'paper') {
      const p = session.papers[sel.id];
      if (!p) return null;
      const hls = session.highlights.filter((h) => h.paperId === p.id).sort((a, b) => a.page - b.page);
      return (
        <div className="map-panel" data-testid="map-panel">
          <button className="icon-btn close" onClick={() => setSel(null)} aria-label="Close">
            ×
          </button>
          <h3>{p.title || 'Untitled'}</h3>
          <p className="muted">{[p.authors.slice(0, 3).join(', '), p.year].filter(Boolean).join(' · ')}</p>
          <button className="btn small primary" onClick={() => onOpenPaper(p.id)}>
            Open in a viewer
          </button>
          <div className="label">Highlights and notes</div>
          {hls.length === 0 && <p className="muted small">None yet.</p>}
          {hls.map((h) => (
            <div key={h.id} className="panel-hl">
              <blockquote className={`bl-${h.color}`}>
                {h.text.slice(0, 300)}
                <span className="muted small"> · p.{h.page}</span>
              </blockquote>
              {h.notes.map((n) => (
                <p key={n.id} className="panel-note">
                  {n.text}
                </p>
              ))}
            </div>
          ))}
        </div>
      );
    }
    const hops = session.hops.filter((h) => h.fromPaperId === sel.from && h.toPaperId === sel.to);
    const a = session.papers[sel.from];
    const b = session.papers[sel.to];
    return (
      <div className="map-panel" data-testid="map-panel">
        <button className="icon-btn close" onClick={() => setSel(null)} aria-label="Close">
          ×
        </button>
        <h3>
          {a?.title || 'Untitled'} → {b?.title || 'Untitled'}
        </h3>
        {hops.map((h) => (
          <div key={h.id} className="panel-hop">
            <div className="label">
              Page {h.page}
              {h.marker ? ` · ${h.marker}` : ''} · {new Date(h.createdAt).toLocaleString()}
            </div>
            {h.context ? (
              <p className="context">
                “<MarkedContext context={h.context} marker={h.marker} />”
              </p>
            ) : (
              <p className="muted small">No citation sentence recorded.</p>
            )}
            {h.referenceText && <p className="reference small">{h.referenceText}</p>}
            {h.resolvedVia && <p className="muted small">Found via {h.resolvedVia}</p>}
            <div className="row">
              <button className="btn small ghost" onClick={() => onOpenHop(h, 'from')}>
                Citing passage
              </button>
              <button className="btn small ghost" onClick={() => onOpenHop(h, 'to')}>
                Cited paper
              </button>
            </div>
          </div>
        ))}
      </div>
    );
  })();

  return (
    <div className="trace-map" data-testid="trace-map">
      <div className="map-toolbar">
        <span>
          {plural(Object.keys(session.papers).length, 'paper')} · {plural(session.hops.length, 'hop')}
        </span>
        <label className="switch-label">
          <input type="checkbox" checked={showNotes} onChange={(e) => setShowNotes(e.target.checked)} /> Notes
        </label>
        <label className="switch-label">
          <input type="checkbox" checked={showContext} onChange={(e) => setShowContext(e.target.checked)} /> Citation context on arrows
        </label>
        <span className="muted small">Click a paper or an arrow for details.</span>
      </div>
      <div className="map-canvas">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={{ padding: 0.2, maxZoom: 1.1 }}
          minZoom={0.15}
          nodesDraggable={false}
          nodesConnectable={false}
          onNodeClick={(_, n) => setSel({ kind: 'paper', id: n.id })}
          onEdgeClick={(_, e) => setSel({ kind: 'edge', from: e.source, to: e.target })}
          onNodeDoubleClick={(_, n) => onOpenPaper(n.id)}
          onPaneClick={() => setSel(null)}
          proOptions={{ hideAttribution: false }}
        >
          <Background gap={20} />
          <Controls showInteractive={false} position="top-left" />
          <MiniMap pannable zoomable nodeStrokeWidth={3} position="bottom-left" />
        </ReactFlow>
        {panel}
      </div>
    </div>
  );
}

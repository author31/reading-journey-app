import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import dagre from '@dagrejs/dagre';
import {
  BaseEdge,
  Background,
  ConnectionMode,
  Controls,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useInternalNode,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type InternalNode,
  type Node,
  type NodeChangeset,
  type NodeProps,
  type Viewport,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { HighlightColor, Hop, MapEndpoint, MapLink, MapNote, Paper, Session } from '../../shared/types';
import { paperOrder, sessionToMermaid } from '../../shared/mermaid';
import { api } from '../api';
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

/** Pan and zoom of each session's map, kept in memory so leaving the map and coming back does not reset them. */
const viewports = new Map<string, { papers: number; viewport: Viewport }>();

function PaperNode({ data, selected }: NodeProps<Node<PaperNodeData>>) {
  const p = data.paper;
  const shown = data.showNotes ? data.notes.slice(0, 4) : [];
  return (
    <div className={`map-node${data.isRoot ? ' root' : ''}${data.isActive ? ' active' : ''}${selected ? ' selected' : ''}`} style={{ width: NODE_W }} data-testid="map-node">
      <Handle type="target" id="in" position={Position.Left} className="map-handle" />
      <Handle type="source" id="t" position={Position.Top} className="map-handle" />
      <Handle type="source" id="b" position={Position.Bottom} className="map-handle" />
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
      <Handle type="source" id="out" position={Position.Right} className="map-handle" />
    </div>
  );
}

// ---------- free notes on the map ----------

const NOTE_W = 220;
const NOTE_COLORS: HighlightColor[] = ['yellow', 'green', 'blue', 'pink', 'purple'];
const noteNodeId = (id: string) => `note:${id}`;
const linkEdgeId = (id: string) => `link:${id}`;

type NoteNodeData = {
  note: MapNote;
  editing: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
};

function NoteNode({ data, selected }: NodeProps<Node<NoteNodeData>>) {
  const n = data.note;
  const cancelled = useRef(false);
  const box = useRef<HTMLTextAreaElement>(null);
  // React Flow moves focus to the node after a click, so focus the editor once that has happened.
  useEffect(() => {
    if (!data.editing) return;
    const t = setTimeout(() => {
      const el = box.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }, 30);
    return () => clearTimeout(t);
  }, [data.editing]);
  return (
    <div className={`map-sticky sticky-${n.color}${selected ? ' selected' : ''}`} style={{ width: NOTE_W }} data-testid="map-sticky">
      <Handle type="source" id="t" position={Position.Top} className="map-handle" />
      <Handle type="source" id="r" position={Position.Right} className="map-handle" />
      <Handle type="source" id="b" position={Position.Bottom} className="map-handle" />
      <Handle type="source" id="l" position={Position.Left} className="map-handle" />
      {data.editing ? (
        <textarea
          ref={box}
          className="nodrag nowheel nopan"
          defaultValue={n.text}
          placeholder="Write a note…"
          rows={Math.min(10, Math.max(3, n.text.split('\n').length + 1))}
          onBlur={(e) => {
            if (cancelled.current) {
              cancelled.current = false;
              return;
            }
            data.onSave(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              cancelled.current = true;
              data.onCancel();
            } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.blur();
          }}
          data-testid="map-sticky-editor"
        />
      ) : n.text ? (
        <div className="sticky-text">{n.text}</div>
      ) : (
        <div className="sticky-placeholder">Empty note. Double-click to write.</div>
      )}
    </div>
  );
}

const nodeTypes = { paper: PaperNode, note: NoteNode };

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

// ---------- connections drawn by hand ----------

type LinkEdgeData = { link: MapLink; selected: boolean; onSelect: () => void };

/** The point where the line from a node's centre towards (tx, ty) leaves the node's box. */
function borderPoint(n: InternalNode, tx: number, ty: number) {
  const { x, y } = n.internals.positionAbsolute;
  const w = n.measured.width ?? 0;
  const h = n.measured.height ?? 0;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  if (!dx && !dy) return { x: cx, y: cy, side: Position.Right };
  const sx = w / 2 / Math.max(Math.abs(dx), 1e-6);
  const sy = h / 2 / Math.max(Math.abs(dy), 1e-6);
  const k = Math.min(sx, sy);
  const side = sx < sy ? (dx > 0 ? Position.Right : Position.Left) : dy > 0 ? Position.Bottom : Position.Top;
  return { x: cx + dx * k, y: cy + dy * k, side };
}

const centre = (n: InternalNode) => ({ x: n.internals.positionAbsolute.x + (n.measured.width ?? 0) / 2, y: n.internals.positionAbsolute.y + (n.measured.height ?? 0) / 2 });

/** A drawn connection: it attaches to whichever side of each card faces the other card. */
function LinkEdge({ id, source, target, markerEnd, data }: EdgeProps<Edge<LinkEdgeData>>) {
  const a = useInternalNode(source);
  const b = useInternalNode(target);
  if (!a || !b) return null;
  const s = borderPoint(a, centre(b).x, centre(b).y);
  const t = borderPoint(b, centre(a).x, centre(a).y);
  const [path, labelX, labelY] = getBezierPath({ sourceX: s.x, sourceY: s.y, sourcePosition: s.side, targetX: t.x, targetY: t.y, targetPosition: t.side });
  const label = data?.link.label;
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} className={`link-edge${data?.selected ? ' edge-selected' : ''}`} interactionWidth={18} />
      {label && (
        <EdgeLabelRenderer>
          <div
            className={`edge-label link-label nodrag nopan${data?.selected ? ' selected' : ''}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            onClick={data?.onSelect}
            data-testid="link-label"
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const edgeTypes = { hop: HopEdge, link: LinkEdge };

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


/** Shortest distance from a point to a rectangle (0 when inside). */
function distToRect(px: number, py: number, r: { x: number; y: number; w: number; h: number }) {
  const dx = Math.max(r.x - px, 0, px - (r.x + r.w));
  const dy = Math.max(r.y - py, 0, py - (r.y + r.h));
  return Math.hypot(dx, dy);
}

const endpointKey = (e: MapEndpoint) => (e.kind === 'note' ? noteNodeId(e.id) : e.id);
const endpointFromNodeId = (id: string): MapEndpoint => (id.startsWith('note:') ? { kind: 'note', id: id.slice(5) } : { kind: 'paper', id });

function noteSnippet(text: string, n = 48) {
  const t = text.trim().replace(/\s+/g, ' ');
  if (!t) return 'Empty note';
  return t.length > n ? t.slice(0, n) + '…' : t;
}

interface Props {
  session: Session;
  activePaperId?: string;
  onSession: (s: Session) => void;
  onOpenPaper: (paperId: string) => void;
  onOpenHop: (hop: Hop, side: 'from' | 'to') => void;
}

type Selection = { kind: 'paper'; id: string } | { kind: 'edge'; from: string; to: string } | { kind: 'note'; id: string } | { kind: 'link'; id: string } | null;

export function TraceMap(props: Props) {
  return (
    <ReactFlowProvider>
      <TraceMapInner {...props} />
    </ReactFlowProvider>
  );
}

function TraceMapInner({ session, activePaperId, onSession, onOpenPaper, onOpenHop }: Props) {
  const [showNotes, setShowNotes] = useState(true);
  const [showContext, setShowContext] = useState(true);
  const [sel, setSel] = useState<Selection>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [dragPos, setDragPos] = useState<Record<string, { x: number; y: number }>>({});
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [revealId, setRevealId] = useState<string | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const flow = useReactFlow();

  const paperCount = Object.keys(session.papers).length;
  // Papers added since the last visit could be off screen, so the map is fitted again then.
  const [savedViewport] = useState(() => {
    const v = viewports.get(session.id);
    return v?.papers === paperCount ? v.viewport : undefined;
  });

  const mapNotes = session.mapNotes ?? [];
  const mapLinks = session.mapLinks ?? [];

  /** Run a map change on the server and show the saved session, or say what went wrong. */
  const run = async (fn: () => Promise<Session>) => {
    try {
      const s = await fn();
      setError(null);
      onSession(s);
      return s;
    } catch (e: any) {
      setError(e.message || 'Could not save that change.');
      return undefined;
    }
  };

  const layout = useMemo(() => {
    // Order papers by when they joined the journey.
    const order = paperOrder(session);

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

    const boxes = new Map<string, { x: number; y: number; w: number; h: number }>();
    for (const id of data.keys()) {
      const n = g.node(id);
      boxes.set(id, { x: n.x - NODE_W / 2, y: n.y - n.height / 2, w: NODE_W, h: n.height });
    }
    return { data, pairs, boxes };
  }, [session.papers, session.hops, session.highlights, session.rootPaperId, activePaperId, showNotes, showContext]);

  /** Where a map note sits now: beside its paper, or at its own map position. */
  const notePosition = (n: MapNote) => {
    const drag = dragPos[n.id];
    if (drag) return drag;
    const box = n.anchorPaperId ? layout.boxes.get(n.anchorPaperId) : undefined;
    return box ? { x: box.x + n.dx, y: box.y + n.dy } : { x: n.dx, y: n.dy };
  };

  /** Turn a map position into the stored form: an offset from the nearest paper card. */
  const placement = (pos: { x: number; y: number }) => {
    const cx = pos.x + NOTE_W / 2;
    const cy = pos.y + 30;
    let best: { id: string; d: number } | undefined;
    for (const [id, box] of layout.boxes) {
      const d = distToRect(cx, cy, box);
      if (!best || d < best.d) best = { id, d };
    }
    const box = best && layout.boxes.get(best.id);
    return box ? { anchorPaperId: best!.id, dx: Math.round(pos.x - box.x), dy: Math.round(pos.y - box.y) } : { anchorPaperId: null, dx: Math.round(pos.x), dy: Math.round(pos.y) };
  };

  const saveNoteText = (id: string, text: string) => {
    setEditingId((cur) => (cur === id ? null : cur));
    const n = mapNotes.find((x) => x.id === id);
    if (n && n.text !== text) run(() => api.patchMapNote(session.id, id, { text }));
  };

  /** Move a new note down until it does not cover another note. */
  const freeSpot = (pos: { x: number; y: number }) => {
    const rects = mapNotes.map((n) => {
      const at = notePosition(n);
      return { x: at.x, y: at.y, w: NOTE_W, h: flow.getNode(noteNodeId(n.id))?.measured?.height ?? 80 };
    });
    const p = { ...pos };
    for (let i = 0; i < 20; i++) {
      const hit = rects.find((r) => p.x < r.x + r.w && p.x + NOTE_W > r.x && p.y < r.y + r.h + 12 && p.y + 70 > r.y);
      if (!hit) break;
      p.y = hit.y + hit.h + 16;
    }
    return p;
  };

  const addNote = async (at: { x: number; y: number }) => {
    const pos = freeSpot(at);
    const p = placement(pos);
    const before = new Set(mapNotes.map((n) => n.id));
    const s = await run(() => api.addMapNote(session.id, { text: '', anchorPaperId: p.anchorPaperId ?? undefined, dx: p.dx, dy: p.dy }));
    const created = s?.mapNotes?.find((n) => !before.has(n.id));
    if (created) {
      setSel({ kind: 'note', id: created.id });
      setEditingId(created.id);
    }
  };

  /** "Add note": beside the selected paper, or in the middle of what is on screen. */
  const addNoteFromToolbar = () => {
    if (sel?.kind === 'paper') {
      const box = layout.boxes.get(sel.id);
      if (box) return addNote({ x: box.x + (box.w - NOTE_W) / 2, y: box.y + box.h + 40 });
    }
    const r = canvasRef.current?.getBoundingClientRect();
    const mid = r ? flow.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 }) : { x: 0, y: 0 };
    return addNote({ x: mid.x - NOTE_W / 2, y: mid.y - 40 });
  };

  const connect = (from: MapEndpoint, to: MapEndpoint) => {
    if (from.kind === to.kind && from.id === to.id) return;
    const exists = mapLinks.find((l) => (endpointKey(l.from) === endpointKey(from) && endpointKey(l.to) === endpointKey(to)));
    if (exists) {
      setSel({ kind: 'link', id: exists.id });
      return;
    }
    const before = new Set(mapLinks.map((l) => l.id));
    run(() => api.addMapLink(session.id, { from, to })).then((s) => {
      const created = s?.mapLinks?.find((l) => !before.has(l.id));
      if (created) setSel({ kind: 'link', id: created.id });
    });
  };

  const deleteNote = (id: string) => {
    if (sel?.kind === 'note' && sel.id === id) setSel(null);
    run(() => api.deleteMapNote(session.id, id));
  };
  const deleteLink = (id: string) => {
    if (sel?.kind === 'link' && sel.id === id) setSel(null);
    run(() => api.deleteMapLink(session.id, id));
  };

  // Bring a paper that was just added by hand into view, once its card is laid out.
  useEffect(() => {
    if (!revealId || !layout.boxes.has(revealId)) return;
    const box = layout.boxes.get(revealId)!;
    flow.setCenter(box.x + box.w / 2, box.y + box.h / 2, { zoom: flow.getZoom(), duration: 300 });
    setRevealId(null);
  }, [revealId, layout, flow]);

  // Leave edit mode if the note being edited disappears.
  useEffect(() => {
    if (editingId && !mapNotes.some((n) => n.id === editingId)) setEditingId(null);
  }, [editingId, mapNotes]);

  const { nodes, edges } = useMemo(() => {
    const nodes: Node[] = [...layout.data].map(([id, d]) => {
      const b = layout.boxes.get(id)!;
      return {
        id,
        type: 'paper',
        position: { x: b.x, y: b.y },
        data: d,
        selected: sel?.kind === 'paper' && sel.id === id,
        draggable: false,
        deletable: false,
      };
    });
    for (const n of mapNotes) {
      nodes.push({
        id: noteNodeId(n.id),
        type: 'note',
        position: notePosition(n),
        data: { note: n, editing: editingId === n.id, onSave: (text: string) => saveNoteText(n.id, text), onCancel: () => setEditingId(null) } satisfies NoteNodeData,
        selected: sel?.kind === 'note' && sel.id === n.id,
        draggable: editingId !== n.id,
        deletable: true,
      });
    }

    const latest = session.hops.reduce<Hop | undefined>((m, h) => (!m || h.createdAt > m.createdAt ? h : m), undefined);
    const edges: Edge[] = [...layout.pairs].map(([k, hops]) => {
      const [from, to] = k.split('>');
      const isSel = sel?.kind === 'edge' && sel.from === from && sel.to === to;
      return {
        id: k,
        source: from,
        target: to,
        sourceHandle: 'out',
        targetHandle: 'in',
        type: 'hop',
        deletable: false,
        animated: !!latest && hops.includes(latest),
        markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
        data: { hops, showContext, selected: isSel, onSelect: () => setSel({ kind: 'edge', from, to }) },
      };
    });
    const nodeIds = new Set(nodes.map((n) => n.id));
    for (const l of mapLinks) {
      const source = endpointKey(l.from);
      const target = endpointKey(l.to);
      if (!nodeIds.has(source) || !nodeIds.has(target)) continue;
      const isSel = sel?.kind === 'link' && sel.id === l.id;
      edges.push({
        id: linkEdgeId(l.id),
        source,
        target,
        type: 'link',
        deletable: true,
        selected: isSel,
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: isSel ? '#4f46e5' : '#0f766e' },
        data: { link: l, selected: isSel, onSelect: () => setSel({ kind: 'link', id: l.id }) } satisfies LinkEdgeData,
      });
    }
    return { nodes, edges };
  }, [layout, mapNotes, mapLinks, sel, editingId, dragPos, showContext, session.hops]);

  const onNodesChange = (changes: NodeChangeset<Node>) => {
    const moved = changes.getByType('position').filter((c) => c.id.startsWith('note:') && c.position);
    if (moved.length) setDragPos((d) => ({ ...d, ...Object.fromEntries(moved.map((c) => [c.id.slice(5), c.position!])) }));
  };

  const onNodeDragStop = async (_e: unknown, node: Node) => {
    if (!node.id.startsWith('note:')) return;
    const id = node.id.slice(5);
    const pos = dragPos[id] ?? node.position;
    await run(() => api.patchMapNote(session.id, id, placement(pos)));
    setDragPos(({ [id]: _, ...rest }) => rest);
  };

  /** Dropping a connection anywhere on a card connects to it, not only on its dots. */
  const onConnectEnd = (event: MouseEvent | TouchEvent, state: { fromNode: { id: string } | null; toNode: { id: string } | null }) => {
    if (!state.fromNode) return;
    let toId = state.toNode?.id;
    if (!toId) {
      const pt = 'changedTouches' in event ? event.changedTouches[0] : event;
      const el = pt ? document.elementFromPoint(pt.clientX, pt.clientY) : null;
      toId = el?.closest<HTMLElement>('.react-flow__node')?.dataset.id;
    }
    if (!toId || toId === state.fromNode.id) return;
    connect(endpointFromNodeId(state.fromNode.id), endpointFromNodeId(toId));
  };

  const onDelete = async ({ nodes: gone, edges: goneEdges }: { nodes: Node[]; edges: Edge[] }) => {
    const notes = gone.filter((n) => n.id.startsWith('note:')).map((n) => n.id.slice(5));
    const goneNoteNodes = new Set(notes.map(noteNodeId));
    const links = goneEdges.filter((e) => e.id.startsWith('link:') && !goneNoteNodes.has(e.source) && !goneNoteNodes.has(e.target)).map((e) => e.id.slice(5));
    let last: Session | undefined;
    try {
      for (const id of notes) last = await api.deleteMapNote(session.id, id);
      for (const id of links) last = await api.deleteMapLink(session.id, id);
    } catch (e: any) {
      setError(e.message);
    }
    if (last) onSession(last);
    setSel(null);
  };

  const onCanvasDoubleClick = (e: ReactMouseEvent) => {
    if (!(e.target as Element).classList.contains('react-flow__pane')) return;
    const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    addNote({ x: p.x - NOTE_W / 2, y: p.y - 24 });
  };

  // ---------- side panel ----------

  const itemName = (e: MapEndpoint) => {
    if (e.kind === 'paper') return session.papers[e.id]?.title || 'Untitled paper';
    const n = mapNotes.find((x) => x.id === e.id);
    return n ? `Note: ${noteSnippet(n.text)}` : 'Missing note';
  };
  const linksOf = (e: MapEndpoint) => mapLinks.filter((l) => endpointKey(l.from) === endpointKey(e) || endpointKey(l.to) === endpointKey(e));

  /** Connections of one item, plus a picker to connect it to another item. */
  const connectionsBlock = (me: MapEndpoint) => {
    const mine = linksOf(me);
    const others: MapEndpoint[] = [
      ...Object.values(session.papers).map((p) => ({ kind: 'paper' as const, id: p.id })),
      ...mapNotes.map((n) => ({ kind: 'note' as const, id: n.id })),
    ].filter((o) => endpointKey(o) !== endpointKey(me));
    return (
      <div className="panel-connections">
        <div className="label">Your connections</div>
        {mine.length === 0 && <p className="muted small">None yet. Drag from a dot on this card’s edge to another card, or pick one below.</p>}
        {mine.map((l) => {
          const out = endpointKey(l.from) === endpointKey(me);
          const other = out ? l.to : l.from;
          return (
            <button key={l.id} className="conn-row" onClick={() => setSel({ kind: 'link', id: l.id })} data-testid="conn-row">
              <span className="conn-dir">{out ? '→' : '←'}</span>
              <span className="conn-name">{itemName(other)}</span>
              {l.label && <span className="conn-label">{l.label}</span>}
            </button>
          );
        })}
        {others.length > 0 && (
          <select
            className="conn-picker"
            value=""
            onChange={(e) => {
              if (e.target.value) connect(me, endpointFromNodeId(e.target.value));
            }}
            data-testid="connect-picker"
          >
            <option value="">Connect to…</option>
            {others.map((o) => (
              <option key={endpointKey(o)} value={endpointKey(o)}>
                {itemName(o).slice(0, 70)}
              </option>
            ))}
          </select>
        )}
      </div>
    );
  };

  const closeBtn = (
    <button className="icon-btn close" onClick={() => setSel(null)} aria-label="Close">
      ×
    </button>
  );

  const panel = (() => {
    if (!sel) return null;
    if (sel.kind === 'paper') {
      const p = session.papers[sel.id];
      if (!p) return null;
      const hls = session.highlights.filter((h) => h.paperId === p.id).sort((a, b) => a.page - b.page);
      return (
        <div className="map-panel" data-testid="map-panel">
          {closeBtn}
          <h3>{p.title || 'Untitled'}</h3>
          <p className="muted">{[p.authors.slice(0, 3).join(', '), p.year].filter(Boolean).join(' · ')}</p>
          <div className="row">
            <button className="btn small primary" onClick={() => onOpenPaper(p.id)}>
              Open in a viewer
            </button>
            <button className="btn small" onClick={addNoteFromToolbar}>
              + Note beside it
            </button>
          </div>
          {connectionsBlock({ kind: 'paper', id: p.id })}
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
    if (sel.kind === 'note') {
      const n = mapNotes.find((x) => x.id === sel.id);
      if (!n) return null;
      return (
        <div className="map-panel" data-testid="map-panel">
          {closeBtn}
          <h3>Map note</h3>
          <NoteTextEditor key={n.id} note={n} onSave={(text) => saveNoteText(n.id, text)} />
          <div className="label">Colour</div>
          <div className="row swatches">
            {NOTE_COLORS.map((c) => (
              <button
                key={c}
                className={`swatch sticky-${c}${n.color === c ? ' on' : ''}`}
                aria-label={c}
                title={c}
                onClick={() => n.color !== c && run(() => api.patchMapNote(session.id, n.id, { color: c }))}
              />
            ))}
          </div>
          {connectionsBlock({ kind: 'note', id: n.id })}
          <p className="muted small">
            Added {new Date(n.createdAt).toLocaleString()}
            {n.anchorPaperId && session.papers[n.anchorPaperId] ? ` · sits beside “${(session.papers[n.anchorPaperId].title || 'Untitled').slice(0, 50)}”` : ''}
          </p>
          <button className="btn small danger-outline" onClick={() => deleteNote(n.id)} data-testid="delete-map-note">
            Delete note
          </button>
        </div>
      );
    }
    if (sel.kind === 'link') {
      const l = mapLinks.find((x) => x.id === sel.id);
      if (!l) return null;
      return (
        <div className="map-panel" data-testid="map-panel">
          {closeBtn}
          <h3>Connection</h3>
          <div className="conn-ends">
            <button className="link-btn" onClick={() => setSel(l.from.kind === 'paper' ? { kind: 'paper', id: l.from.id } : { kind: 'note', id: l.from.id })}>
              {itemName(l.from)}
            </button>
            <span className="conn-dir">→</span>
            <button className="link-btn" onClick={() => setSel(l.to.kind === 'paper' ? { kind: 'paper', id: l.to.id } : { kind: 'note', id: l.to.id })}>
              {itemName(l.to)}
            </button>
          </div>
          <div className="label">Label</div>
          <LabelEditor key={l.id} link={l} onSave={(label) => run(() => api.patchMapLink(session.id, l.id, { label }))} />
          <div className="row">
            <button className="btn small" onClick={() => run(() => api.patchMapLink(session.id, l.id, { reverse: true }))}>
              ⇄ Reverse direction
            </button>
            <button className="btn small danger-outline" onClick={() => deleteLink(l.id)} data-testid="delete-map-link">
              Delete connection
            </button>
          </div>
        </div>
      );
    }
    const hops = session.hops.filter((h) => h.fromPaperId === sel.from && h.toPaperId === sel.to);
    const a = session.papers[sel.from];
    const b = session.papers[sel.to];
    return (
      <div className="map-panel" data-testid="map-panel">
        {closeBtn}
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
          {mapNotes.length > 0 && ` · ${plural(mapNotes.length, 'map note')}`}
          {mapLinks.length > 0 && ` · ${plural(mapLinks.length, 'connection')}`}
        </span>
        <button className="btn small" onClick={addNoteFromToolbar} data-testid="add-map-note">
          + Note
        </button>
        <button className="btn small" aria-expanded={adding} onClick={() => setAdding((a) => !a)} data-testid="add-map-paper">
          + Paper
        </button>
        <button className="btn small" onClick={() => downloadMermaid(session)} title="Download the papers, notes and connections as a Mermaid diagram" data-testid="export-mermaid">
          Export Mermaid
        </button>
        <label className="switch-label">
          <input type="checkbox" checked={showNotes} onChange={(e) => setShowNotes(e.target.checked)} /> Highlight notes
        </label>
        <label className="switch-label">
          <input type="checkbox" checked={showContext} onChange={(e) => setShowContext(e.target.checked)} /> Citation context on arrows
        </label>
        {error ? (
          <span className="error small" role="alert">
            {error}
          </span>
        ) : (
          <span className="muted small">Double-click empty space for a note. Drag from a card’s edge dot to another card to connect them.</span>
        )}
      </div>
      <div className="map-canvas" ref={canvasRef} onDoubleClick={onCanvasDoubleClick}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView={!savedViewport}
          defaultViewport={savedViewport}
          onMoveEnd={(_, viewport) => viewports.set(session.id, { papers: paperCount, viewport })}
          fitViewOptions={{ padding: 0.2, maxZoom: 1.1 }}
          minZoom={0.15}
          connectionMode={ConnectionMode.Loose}
          connectOnClick={false}
          connectionRadius={30}
          zoomOnDoubleClick={false}
          elevateEdgesOnSelect={false}
          deleteKeyCode={['Backspace', 'Delete']}
          onNodesChange={onNodesChange}
          onNodeDragStop={onNodeDragStop}
          onConnectEnd={onConnectEnd}
          onDelete={onDelete}
          onNodeClick={(_, n) => setSel(n.id.startsWith('note:') ? { kind: 'note', id: n.id.slice(5) } : { kind: 'paper', id: n.id })}
          onEdgeClick={(_, e) => setSel(e.id.startsWith('link:') ? { kind: 'link', id: e.id.slice(5) } : { kind: 'edge', from: e.source, to: e.target })}
          onNodeDoubleClick={(_, n) => (n.id.startsWith('note:') ? setEditingId(n.id.slice(5)) : onOpenPaper(n.id))}
          onPaneClick={() => setSel(null)}
          proOptions={{ hideAttribution: false }}
        >
          <Background gap={20} />
          <Controls showInteractive={false} position="top-left" />
          <MiniMap pannable zoomable nodeStrokeWidth={3} position="bottom-left" nodeColor={(n) => (n.type === 'note' ? '#f3d55b' : '#e2e2e2')} />
        </ReactFlow>
        {adding && (
          <AddPaperForm
            sessionId={session.id}
            onClose={() => setAdding(false)}
            onAdded={(s, paperId) => {
              onSession(s);
              setAdding(false);
              setSel({ kind: 'paper', id: paperId });
              setRevealId(paperId);
            }}
          />
        )}
        {panel}
      </div>
    </div>
  );
}

function downloadMermaid(session: Session) {
  const url = URL.createObjectURL(new Blob([sessionToMermaid(session)], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${session.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 80) || 'reading-journey'}.mmd`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Add a paper to the map from a link or a PDF file, without following a citation. */
function AddPaperForm({ sessionId, onAdded, onClose }: { sessionId: string; onAdded: (s: Session, paperId: string) => void; onClose: () => void }) {
  const [source, setSource] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const add = async (fn: () => Promise<{ session: Session; paperId: string }>) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      onAdded(r.session, r.paperId);
    } catch (e: any) {
      setError(e.message || 'Could not add that paper.');
      setBusy(false);
    }
  };
  const upload = (file: File) =>
    add(async () => {
      // Check first, so a wrong file does not leave an empty paper on the map.
      if (!(await file.slice(0, 1024).text()).includes('%PDF-')) throw new Error('That file is not a PDF.');
      const r = await api.addPaper(sessionId, { upload: true, fileName: file.name });
      return { session: await api.uploadPaper(sessionId, r.paperId, file), paperId: r.paperId };
    });

  return (
    <form
      className="map-add-paper"
      onSubmit={(e) => {
        e.preventDefault();
        if (source.trim()) add(() => api.addPaper(sessionId, { source: source.trim() }));
      }}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
      data-testid="add-paper-form"
    >
      <button type="button" className="icon-btn close" onClick={onClose} aria-label="Close">
        ×
      </button>
      <label>
        Add a paper
        <input value={source} onChange={(e) => setSource(e.target.value)} placeholder="arXiv link or id, DOI, or a PDF address" disabled={busy} autoFocus name="paper-source" />
      </label>
      <div className="row">
        <button className="btn small primary" disabled={busy || !source.trim()}>
          {busy ? 'Adding…' : 'Add'}
        </button>
        <button type="button" className="btn small ghost" disabled={busy} onClick={() => fileInput.current?.click()}>
          Upload a PDF
        </button>
      </div>
      <input
        ref={fileInput}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) upload(f);
        }}
        data-testid="add-paper-file"
      />
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** The note's text in the side panel; saved when the box loses focus. */
function NoteTextEditor({ note, onSave }: { note: MapNote; onSave: (text: string) => void }) {
  const [draft, setDraft] = useState(note.text);
  useEffect(() => setDraft(note.text), [note.text]);
  return (
    <textarea
      className="panel-note-editor"
      rows={6}
      value={draft}
      placeholder="Write a note…"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== note.text && onSave(draft)}
      data-testid="map-note-text"
    />
  );
}

/** The connection's label; saved on Enter or when the box loses focus. */
function LabelEditor({ link, onSave }: { link: MapLink; onSave: (label: string) => void }) {
  const [draft, setDraft] = useState(link.label ?? '');
  useEffect(() => setDraft(link.label ?? ''), [link.label]);
  return (
    <input
      value={draft}
      maxLength={200}
      placeholder="e.g. contradicts, builds on, same dataset"
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      onBlur={() => draft.trim() !== (link.label ?? '') && onSave(draft)}
      data-testid="link-label-input"
    />
  );
}

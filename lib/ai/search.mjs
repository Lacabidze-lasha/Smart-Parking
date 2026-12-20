// AI 1 — Search.  BFS (unweighted nearest feasible bay) and A* (shortest route from the
// gate to a bay) over an explicit lot graph.  NOTE: the geometry below is an INDICATIVE
// diagram for the app; a physical site survey is required before real deployment.

export const AISLE_X = [4, 12, 20, 28, 36, 44, 52, 60, 68, 76];
export const AISLE_Y = [4, 12, 20, 28, 36];
export const GATE = { id: 'gate', x: -2, y: 4, label: 'Gate' };
const nid = (x, y) => `a:${x},${y}`;

/** Nearest aisle node for a bay coordinate. */
export function accessNode(s) {
  let best = null, bd = Infinity;
  for (const ax of AISLE_X) for (const ay of AISLE_Y) {
    const d = Math.hypot(ax - s.x, ay - s.y);
    if (d < bd) { bd = d; best = { x: ax, y: ay }; }
  }
  return best;
}

export function buildGraph(spaces) {
  const adj = new Map();
  const pos = new Map();
  const add = (id, x, y) => { if (!adj.has(id)) { adj.set(id, []); pos.set(id, { x, y }); } };
  const link = (a, b) => {
    const pa = pos.get(a), pb = pos.get(b);
    const w = Math.hypot(pa.x - pb.x, pa.y - pb.y);
    adj.get(a).push({ to: b, w }); adj.get(b).push({ to: a, w });
  };
  for (const x of AISLE_X) for (const y of AISLE_Y) add(nid(x, y), x, y);
  for (const x of AISLE_X) for (const y of AISLE_Y) {
    if (AISLE_X.includes(x + 8)) link(nid(x, y), nid(x + 8, y));
    if (AISLE_Y.includes(y + 8)) link(nid(x, y), nid(x, y + 8));
  }
  add(GATE.id, GATE.x, GATE.y);
  link(GATE.id, nid(4, 4));
  for (const s of spaces) {
    const id = `bay:${s.code}`;
    add(id, s.x, s.y);
    const a = accessNode(s);
    link(id, nid(a.x, a.y));
  }
  return { adj, pos };
}

class Heap {
  constructor() { this.a = []; }
  push(item) { const a = this.a; a.push(item); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p].f <= a[i].f) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() { const a = this.a; const top = a[0]; const last = a.pop(); if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && a[l].f < a[m].f) m = l; if (r < a.length && a[r].f < a[m].f) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } } return top; }
  get size() { return this.a.length; }
}

/** BFS — nearest bay satisfying `predicate`, with the explored order returned for the UI. */
export function bfsNearest(graph, predicate) {
  const { adj, pos } = graph;
  const q = [GATE.id];
  const seen = new Set([GATE.id]);
  const parent = new Map();
  const order = [];
  let found = null;
  while (q.length) {
    const cur = q.shift();
    order.push(cur);
    if (cur.startsWith('bay:')) {
      const code = cur.slice(4);
      if (predicate(code)) { found = cur; break; }
    }
    for (const e of adj.get(cur) || []) {
      if (seen.has(e.to)) continue;
      seen.add(e.to); parent.set(e.to, cur); q.push(e.to);
    }
  }
  if (!found) return { found: false, explored: order.length, order, path: [], distance: 0 };
  const path = [];
  for (let c = found; c; c = parent.get(c)) path.unshift(c);
  return { found: true, code: found.slice(4), path: path.map(id => ({ id, ...pos.get(id) })), distance: pathDistance(path, pos), explored: order.length, order };
}

function pathDistance(path, pos) {
  let d = 0;
  for (let i = 1; i < path.length; i++) { const a = pos.get(path[i - 1]), b = pos.get(path[i]); d += Math.hypot(a.x - b.x, a.y - b.y); }
  return +d.toFixed(2);
}

/** A* — shortest route between two nodes with Euclidean heuristic. */
export function astar(graph, fromId, toId) {
  const { adj, pos } = graph;
  const h = (id) => { const p = pos.get(id), t = pos.get(toId); return Math.hypot(p.x - t.x, p.y - t.y); };
  const g = new Map([[fromId, 0]]);
  const parent = new Map();
  const heap = new Heap();
  heap.push({ id: fromId, f: h(fromId) });
  const closed = new Set();
  let expanded = 0;
  while (heap.size) {
    const { id } = heap.pop();
    if (closed.has(id)) continue;
    closed.add(id); expanded++;
    if (id === toId) {
      const path = [];
      for (let c = id; c; c = parent.get(c)) path.unshift(c);
      return { found: true, path: path.map(n => ({ id: n, ...pos.get(n) })), distance: +(g.get(id)).toFixed(2), expanded };
    }
    for (const e of adj.get(id) || []) {
      const ng = g.get(id) + e.w;
      if (ng < (g.get(e.to) ?? Infinity)) { g.set(e.to, ng); parent.set(e.to, id); heap.push({ id: e.to, f: ng + h(e.to) }); }
    }
  }
  return { found: false, path: [], distance: null, expanded };
}

export function routeFromGate(graph, spaceCode) {
  return astar(graph, GATE.id, `bay:${spaceCode}`);
}

export function lotLayout(spaces) {
  return { aisles: { x: AISLE_X, y: AISLE_Y }, gate: GATE, spaces: spaces.map(s => ({ code: s.code, x: s.x, y: s.y, kind: s.kind })) };
}

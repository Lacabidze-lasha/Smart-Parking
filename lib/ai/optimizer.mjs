// AI 4 — Optimization.  Constraint-based batch allocation solved as a min-cost
// maximum-flow (successive shortest paths): maximise the number of served requests
// (utilisation) subject to hard eligibility, then minimise distance + waiting + fairness
// penalties.  Hard constraints are enforced before the solver (edge only exists when the
// bay is legally compatible), so the objective can never override them.

export function minCostMaxFlow(n, edges, S, T) {
  const adj = Array.from({ length: n }, () => []);
  const addEdge = (u, v, cap, cost) => {
    adj[u].push({ to: v, cap, cost, rev: adj[v].length });
    adj[v].push({ to: u, cap: 0, cost: -cost, rev: adj[u].length - 1 });
  };
  for (const e of edges) addEdge(e.u, e.v, e.cap, e.cost);
  let flow = 0, cost = 0;
  const INF = 1e15;
  for (;;) {
    const dist = new Array(n).fill(INF); dist[S] = 0;
    const inq = new Array(n).fill(false); const pv = new Array(n).fill(-1), pe = new Array(n).fill(-1);
    const q = [S]; inq[S] = true;
    while (q.length) {
      const u = q.shift(); inq[u] = false;
      for (let i = 0; i < adj[u].length; i++) {
        const e = adj[u][i];
        if (e.cap > 0 && dist[u] + e.cost < dist[e.to]) {
          dist[e.to] = dist[u] + e.cost; pv[e.to] = u; pe[e.to] = i;
          if (!inq[e.to]) { inq[e.to] = true; q.push(e.to); }
        }
      }
    }
    if (dist[T] === INF) break;
    let push = Infinity;
    for (let v = T; v !== S; v = pv[v]) push = Math.min(push, adj[pv[v]][pe[v]].cap);
    for (let v = T; v !== S; v = pv[v]) { const e = adj[pv[v]][pe[v]]; e.cap -= push; adj[v][e.rev].cap += push; }
    flow += push; cost += push * dist[T];
  }
  return { flow, cost, adj };
}

/**
 * @param {Array<{id, category, arrival, waitMin, feasible: Array<{code, distance}>}>} requests
 * @param {Array<{code}>} spaces usable bays (already filtered for the planning window)
 */
export function optimize(requests, spaces, weights = { utilization: 40, fairness: 25, waiting: 20, conflicts: 15 }) {
  const spaceIndex = new Map(spaces.map((s, i) => [s.code, i]));
  const nReq = requests.length;
  const nSp = spaces.length;
  const S = 0, T = 1 + nReq + nSp, N = T + 1;
  const edges = [];
  const demand = {}, allowed = {};
  requests.forEach((r, i) => {
    edges.push({ u: S, v: 1 + i, cap: 1, cost: 0 });
    demand[r.category] = (demand[r.category] || 0) + 1;
    allowed[r.category] = (allowed[r.category] || 0) + (r.feasible?.length || 0);
    for (const f of r.feasible || []) {
      const j = spaceIndex.get(f.code); if (j == null) continue;
      edges.push({ u: 1 + i, v: 1 + nReq + j, cap: 1, cost: edgeCost(r, f, demand, allowed, weights) });
    }
  });
  for (let j = 0; j < nSp; j++) edges.push({ u: 1 + nReq + j, v: T, cap: 1, cost: 0 });

  const { flow, cost, adj } = minCostMaxFlow(N, edges, S, T);
  const assignment = [];
  requests.forEach((r, i) => {
    for (const e of adj[1 + i]) {
      if (e.to > 1 + nReq && e.to < T && e.cap === 0) {          // edge carries flow
        const sp = spaces[e.to - 1 - nReq];
        assignment.push({ requestId: r.id, spaceCode: sp.code, cost: e.cost });
      }
    }
  });
  const assignedIds = new Set(assignment.map(a => a.requestId));
  const unassigned = requests.filter(r => !assignedIds.has(r.id)).map(r => r.id);

  // baseline: first-come-first-served greedy, nearest feasible free bay
  const taken = new Set(); const base = {};
  for (const r of [...requests].sort((a, b) => a.arrival - b.arrival)) {
    const pick = [...(r.feasible || [])].filter(f => !taken.has(f.code)).sort((a, b) => a.distance - b.distance)[0];
    if (pick) { taken.add(pick.code); base[r.id] = pick.code; }
  }
  const metrics = (assignedMap, assignedCount) => {
    const byCat = {}, servedCat = {};
    for (const r of requests) { byCat[r.category] = (byCat[r.category] || 0) + 1; if (assignedMap[r.id]) servedCat[r.category] = (servedCat[r.category] || 0) + 1; }
    let gap = 0;
    for (const c of Object.keys(byCat)) gap += Math.abs((servedCat[c] || 0) / Math.max(1, assignedCount) - byCat[c] / Math.max(1, requests.length));
    const F = 1 - gap / 2;
    const U = assignedCount / Math.max(1, Math.min(requests.length, spaces.length));
    const unservedWait = requests.filter(r => !assignedMap[r.id]).reduce((a, r) => a + (r.waitMin || 0), 0);
    const Q = unservedWait / Math.max(1, requests.length * 60);           // normalised 0..1
    const C = 0;                                                            // constraints enforced on edges
    const w = weights;
    const score = (w.utilization * U + w.fairness * F - w.waiting * Q - w.conflicts * C) / ((w.utilization + w.fairness + w.waiting + w.conflicts) || 100);
    return { utilization: +U.toFixed(3), fairness: +F.toFixed(3), waitingPenalty: +Q.toFixed(3), conflicts: C, score: +score.toFixed(3) };
  };
  const optMap = Object.fromEntries(assignment.map(a => [a.requestId, a.spaceCode]));
  return {
    flow, totalCost: cost, assignment, unassigned,
    metrics: { optimizer: metrics(optMap, flow), baseline: metrics(base, Object.keys(base).length), baselineAssignment: base },
    weights, algorithm: 'min-cost max-flow (successive shortest paths)',
  };
}

function edgeCost(r, f, demand, allowed, w) {
  const pressure = (demand[r.category] || 1) / Math.max(1, allowed[r.category] || 1);   // >1 = oversubscribed category
  const fairness = -(w.fairness * 10) * Math.min(1, pressure);             // scarcer category → cheaper
  return Math.round(f.distance * 4 + fairness + (r.waitMin || 0) * 0.5);
}

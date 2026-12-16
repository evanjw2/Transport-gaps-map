// Client-side rail route planner (U-Bahn, S-Bahn, tram) that can route around today's disruptions.
// Pure: no DOM, no fetch. Shared by the page (browser global) and tests (Node).
(function (root) {
  const SPEED = { ubahn: 34, sbahn: 45, sbahnCity: 38, tram: 17 }; // km/h incl. stops
  const WAIT = { ubahn: 2.5, sbahn: 5, tram: 4 }; // half headway, min
  const DWELL = 0.5, DETOUR = 1.15, WALK_KMH = 4.6, WALK_DETOUR = 1.3;
  const CHANGE_WALK = 2, TRANSFER_PENALTY = 1;
  const WALK_LINK_M = 700, ACCESS_M = 1500, ACCESS_N = 4, DIRECT_WALK_M = 3000;
  const RAIL = new Set(['ubahn', 'sbahn', 'tram']);
  // 'announced' = curated events with a dated public source (their closedStops are documented as routed around); 'expected' is unconfirmed.
  const ROUTABLE_STATUS = new Set(['live', 'official', 'demo', 'announced']);
  // Areas (protests, strikes in one district) and network-wide strikes are planned ahead, so announced ones count too.
  const AREA_STATUS = new Set(['live', 'official', 'demo', 'announced', 'expected']);
  const GATE_RING_M = 900, GATE_WALK_MAX_M = 2500; // gateways: open stations up to 900 m outside an area, linked by walks up to 2.5 km
  const MODE_NAME = { ubahn: 'U-Bahn', sbahn: 'S-Bahn', tram: 'Tram' };

  function meters(aLat, aLng, bLat, bLng) {
    const k = Math.PI / 180, x = (bLng - aLng) * k * Math.cos(((aLat + bLat) / 2) * k), y = (bLat - aLat) * k;
    return Math.sqrt(x * x + y * y) * 6371000;
  }
  const walkMin = (m) => (m * WALK_DETOUR) / 1000 / WALK_KMH * 60;

  // ---- circles: local flat coordinates in metres around the area centre ----
  const RAD = Math.PI / 180, EARTH = 6371000;
  const toXY = (c, lat, lng) => [(lng - c.lng) * RAD * Math.cos(c.lat * RAD) * EARTH, (lat - c.lat) * RAD * EARTH];
  const fromXY = (c, x, y) => [Math.round((c.lat + y / EARTH / RAD) * 1e5) / 1e5, Math.round((c.lng + x / (EARTH * RAD * Math.cos(c.lat * RAD))) * 1e5) / 1e5];
  const inside = (area, lat, lng) => area.lat == null || meters(area.lat, area.lng, lat, lng) <= area.radiusM;
  function segmentHits(area, P, Q) {
    if (area.lat == null) return true;
    const p = toXY(area, P.lat, P.lng), q = toXY(area, Q.lat, Q.lng);
    const dx = q[0] - p[0], dy = q[1] - p[1], len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(p[0] * dx + p[1] * dy) / len2)) : 0;
    return Math.hypot(p[0] + t * dx, p[1] + t * dy) < area.radiusM;
  }
  // Shortest walk from P to Q that stays outside the circle: tangent, arc along the edge, tangent.
  // Starting (or ending) inside: leave by the nearest edge, then go around. Right in the centre, walk straight out.
  // Returns { m, path } (path = null when the straight line is fine).
  function walkAround(area, P, Q) {
    const straight = meters(P.lat, P.lng, Q.lat, Q.lng);
    if (area.lat == null || !segmentHits(area, P, Q)) return { m: straight, path: null };
    const r = area.radiusM, p = toXY(area, P.lat, P.lng), q = toXY(area, Q.lat, Q.lng);
    const rp = Math.hypot(p[0], p[1]), rq = Math.hypot(q[0], q[1]);
    if (rp < r && rq < r) return { m: straight, path: null };
    const edgeOf = (v, len) => { const k = (r * 1.03) / len; const [lat, lng] = fromXY(area, v[0] * k, v[1] * k); return { lat, lng }; };
    if (rp < r) {
      if (rp < 0.3 * r) return { m: straight, path: null };
      const E = edgeOf(p, rp), rest = walkAround(area, E, Q), out = meters(P.lat, P.lng, E.lat, E.lng);
      return { m: out + rest.m, path: [[P.lat, P.lng], ...(rest.path || [[E.lat, E.lng], [Q.lat, Q.lng]])] };
    }
    if (rq < r) {
      const back = walkAround(area, Q, P);
      return { m: back.m, path: back.path ? back.path.slice().reverse() : null };
    }
    const dp = rp, dq = rq;
    const ap = Math.atan2(p[1], p[0]), aq = Math.atan2(q[1], q[0]);
    let d = aq - ap; while (d > Math.PI) d -= 2 * Math.PI; while (d <= -Math.PI) d += 2 * Math.PI;
    const sgn = d >= 0 ? 1 : -1, ep = Math.acos(r / dp), eq = Math.acos(r / dq);
    const arc = Math.max(0, Math.abs(d) - ep - eq);
    const m = Math.sqrt(dp * dp - r * r) + Math.sqrt(dq * dq - r * r) + r * arc;
    const path = [[P.lat, P.lng]], steps = Math.max(2, Math.ceil(arc / 0.15)), a0 = ap + sgn * ep, rr = r * 1.03;
    for (let k = 0; k <= steps; k++) { const a = a0 + sgn * arc * k / steps; path.push(fromXY(area, Math.cos(a) * rr, Math.sin(a) * rr)); }
    path.push([Q.lat, Q.lng]);
    return { m, path };
  }

  // Umlaut/ß-insensitive normalisation; `alt` spells umlauts out (ü -> ue) so "muenchner" also matches.
  function norm(s, alt) {
    let t = String(s || '').toLowerCase().replace(/ß/g, 'ss');
    t = alt ? t.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue') : t.replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u');
    return t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  }

  // Tiny binary min-heap of [cost, node].
  function Heap() { this.a = []; }
  Heap.prototype.push = function (c, n) {
    const a = this.a; a.push([c, n]);
    for (let i = a.length - 1; i > 0;) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  };
  Heap.prototype.pop = function () {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  };

  function createRouter(linesData) {
    const data = linesData || root.TransportGapsLines;
    const stations = data.stations.map(([id, lat, lng, name], i) => ({ id, name, lat, lng, lines: [], index: i }));
    const byId = new Map(stations.map((s) => [s.id, s]));
    const lines = data.lines;
    const N = stations.length;

    // Nodes: 0..N-1 platform nodes; then one ride node per (station, line).
    const rideNode = new Map(); // `${line}|${stationIndex}` -> node
    const nodeInfo = []; // ride node -> { s, line }
    const adj = []; // node -> [{ to, kind, w, line?, m? }]
    for (let i = 0; i < N; i++) adj.push([]);
    const ride = (line, s) => {
      const key = line + '|' + s;
      if (!rideNode.has(key)) {
        const n = N + nodeInfo.length;
        rideNode.set(key, n); nodeInfo.push({ s, line }); adj.push([]);
        stations[s].lines.push(line);
        adj[s].push({ to: n, kind: 'board', line });
        adj[n].push({ to: s, kind: 'alight', w: CHANGE_WALK + TRANSFER_PENALTY });
      }
      return rideNode.get(key);
    };
    const pathEdges = {}; // line -> Map('a,b' -> [pathIndex, forward])
    for (const [label, line] of Object.entries(lines)) {
      pathEdges[label] = new Map();
      line.paths.forEach((path, pi) => {
        for (let k = 1; k < path.length; k++) {
          const a = path[k - 1], b = path[k];
          if (pathEdges[label].has(a + ',' + b)) continue;
          pathEdges[label].set(a + ',' + b, [pi, true]); pathEdges[label].set(b + ',' + a, [pi, false]);
          const A = stations[a], B = stations[b], m = meters(A.lat, A.lng, B.lat, B.lng);
          const city = A.id.startsWith('de:09162:') && B.id.startsWith('de:09162:');
          const speed = line.mode === 'sbahn' ? (city ? SPEED.sbahnCity : SPEED.sbahn) : SPEED[line.mode] || SPEED.tram;
          const w = (m * DETOUR) / 1000 / speed * 60 + DWELL;
          const na = ride(label, a), nb = ride(label, b);
          adj[na].push({ to: nb, kind: 'ride', w, line: label }); adj[nb].push({ to: na, kind: 'ride', w, line: label });
        }
      });
    }
    for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
      const m = meters(stations[i].lat, stations[i].lng, stations[j].lat, stations[j].lng);
      if (m <= WALK_LINK_M) { const w = walkMin(m); adj[i].push({ to: j, kind: 'walk', w, m }); adj[j].push({ to: i, kind: 'walk', w, m }); }
    }
    const M = adj.length, SRC = M, DST = M + 1;

    // ---- search / nearest ----
    const searchKeys = stations.map((s) => {
      const keys = [norm(s.name), norm(s.name, true)];
      for (const k of keys.slice()) {
        if (/\bhbf\b/.test(k)) keys.push(k.replace(/\bhbf\b/, 'hauptbahnhof'));
        if (/\bhauptbahnhof\b/.test(k)) keys.push(k.replace(/\bhauptbahnhof\b/, 'hbf'));
      }
      for (const k of keys.slice()) if (/^(munchen|muenchen) /.test(k)) keys.push(k.replace(/^\w+ /, ''));
      return keys;
    });
    function search(query, limit = 8) {
      const qs = [norm(query), norm(query, true)].filter(Boolean);
      if (!qs.length) return [];
      const scored = [];
      stations.forEach((s, i) => {
        let best = 0;
        for (const k of searchKeys[i]) for (const q of qs) {
          if (k.startsWith(q)) best = Math.max(best, 3);
          else if ((' ' + k).includes(' ' + q)) best = Math.max(best, 2);
          else if (k.includes(q)) best = Math.max(best, 1);
        }
        if (best) scored.push([best, s]);
      });
      scored.sort((a, b) => b[0] - a[0] || b[1].lines.length - a[1].lines.length || a[1].name.length - b[1].name.length);
      return scored.slice(0, limit).map((x) => x[1]);
    }
    function nearest(lat, lng, limit = 3, maxMeters = ACCESS_M) {
      return stations.map((station) => ({ station, meters: Math.round(meters(lat, lng, station.lat, station.lng)) }))
        .filter((x) => x.meters <= maxMeters).sort((a, b) => a.meters - b.meters).slice(0, limit)
        .map((x) => ({ ...x, walkMinutes: Math.round(walkMin(x.meters) * 10) / 10 }));
    }

    // ---- disruptions ----
    function active(item, now) {
      const t = now.getTime();
      if (item.start && Date.parse(item.start) > t + 30 * 60000) return false;
      return !(item.end && Date.parse(item.end) <= t);
    }
    function matchStation(stop) {
      if (stop.id) { const s = byId.get(String(stop.id).split(':').slice(0, 3).join(':')); if (s) return s; }
      const n = norm(stop.name).replace(/^munchen /, '');
      if (!n || stop.lat == null) return null;
      return stations.find((s) => norm(s.name).replace(/^munchen /, '') === n && meters(s.lat, s.lng, stop.lat, stop.lng) <= 300) || null;
    }
    function disruptions(items = [], networkLines = [], now = new Date(), opts = {}) {
      const out = { closed: {}, down: {}, delays: {}, areas: [] };
      for (const item of items || []) {
        if (opts.planned && item.status === 'live') continue; // today's live notices don't apply to another day
        const area = AREA_STATUS.has(item.status) && active(item, now) && areaOf(item);
        if (area) out.areas.push(area);
        if (!ROUTABLE_STATUS.has(item.status) || !active(item, now)) continue;
        const rail = (item.lines || []).filter((l) => RAIL.has(l.mode) && lines[l.label]);
        const stops = item.stops || [];
        if (item.status === 'live' && item.severity >= 3 && !stops.length) {
          for (const l of rail) out.down[l.label] = { reason: item.title, itemId: item.id };
        }
        for (const stop of stops) {
          if (stop.role !== 'closed') continue;
          const s = matchStation(stop);
          if (!s) continue;
          for (const l of rail) if (s.lines.includes(l.label)) {
            out.closed[l.label + '|' + s.id] = { line: l.label, stationId: s.id, station: s.name, reason: item.title, itemId: item.id };
          }
        }
      }
      if (opts.planned) return out; // planning for another day: live delays don't apply
      for (const l of networkLines || []) {
        if (!lines[l.label]) continue;
        let min = (l.avg || 0) + Math.min(4 * (l.cancelled || 0), 12) + (l.status === 'disrupted' ? 5 : 0);
        min = Math.round(min * 10) / 10;
        if (min <= 0) continue;
        const reason = l.status === 'disrupted' ? `${l.label} disrupted, +${Math.round(min)} min (live)` : `${l.label} +${Math.round(min)} min late (live)`;
        out.delays[l.label] = { minutes: min, reason, itemId: null };
      }
      return out;
    }
    // An item becomes an area when it has `area` (circle) or is a strike on whole modes (no lines named).
    // blocks: modes that can't run inside · stopsClosed: modes that pass through but don't stop · walk: 'around' | 'through'
    function areaOf(item) {
      const a = item.area;
      const rail = (list) => (list || []).filter((m) => RAIL.has(m));
      if (a) {
        const lat = Number.isFinite(a.lat) ? a.lat : item.location && item.location.lat;
        const lng = Number.isFinite(a.lng) ? a.lng : item.location && item.location.lng;
        const global = !Number.isFinite(lat) || !Number.isFinite(a.radiusM);
        if (global && item.cause !== 'strike') return null; // an area without a place can't be routed around
        return { id: item.id, itemId: item.id, cause: item.cause, reason: item.title, label: a.label || item.place || item.title,
          lat: global ? null : lat, lng: global ? null : lng, radiusM: global ? null : a.radiusM,
          blocks: rail(a.blocks), stopsClosed: rail(a.stopsClosed), walk: a.walk === 'around' ? 'around' : 'through',
          reduced: a.reducedWait ? { modes: rail(a.reducedModes || a.blocks), minutes: Number(a.reducedWait) } : null };
      }
      if (item.cause === 'strike' && !(item.lines || []).length && rail(item.modes).length) {
        return { id: item.id, itemId: item.id, cause: 'strike', reason: item.title, label: 'strike', lat: null, lng: null, radiusM: null,
          blocks: rail(item.modes), stopsClosed: [], walk: 'through', reduced: null };
      }
      return null;
    }
    const blockedCache = new WeakMap();
    // Everything the search must avoid for one disruptions object (cached): blocked nodes and edges,
    // extra board waits, walk-around areas, and gateway walks linking the open stations around each area.
    function blockedFor(dis) {
      if (!dis) return null;
      if (blockedCache.has(dis)) return blockedCache.get(dis);
      const nodes = new Uint8Array(M), edges = new Set(), extra = new Map(), wait = new Map(), gateways = new Map();
      for (const c of Object.values(dis.closed || {})) {
        const st = byId.get(c.stationId), n = st && rideNode.get(c.line + '|' + st.index);
        if (n != null) nodes[n] = 1;
      }
      nodeInfo.forEach((info, k) => { if ((dis.down || {})[info.line]) nodes[N + k] = 1; });
      const areas = dis.areas || [];
      const around = areas.filter((ar) => ar.walk === 'around' && ar.lat != null);
      for (const ar of areas) {
        const inArea = stations.map((st) => inside(ar, st.lat, st.lng));
        nodeInfo.forEach((info, k) => {
          const mode = lineMode(info.line), n = N + k, st = info.s;
          if (ar.blocks.includes(mode)) {
            if (inArea[st]) nodes[n] = 1;
            else if (ar.lat != null) for (const e of adj[n]) if (e.kind === 'ride' && !inArea[nodeInfo[e.to - N].s] && segmentHits(ar, stations[st], stations[nodeInfo[e.to - N].s])) edges.add(e);
          }
          if (inArea[st] && ar.stopsClosed.includes(mode)) {
            for (const e of adj[st]) if (e.to === n) edges.add(e);
            for (const e of adj[n]) if (e.kind === 'alight') edges.add(e);
          }
          if (inArea[st] && ar.reduced && ar.reduced.modes.includes(mode)) wait.set(n, (wait.get(n) || 0) + ar.reduced.minutes);
        });
        if (ar.lat == null) continue;
        // gateways: open stations in a ring just outside the circle, linked to each other by walks around (or through) it
        const gates = stations.filter((st) => !inArea[st.index] && meters(ar.lat, ar.lng, st.lat, st.lng) <= ar.radiusM + GATE_RING_M).map((st) => st.index);
        gateways.set(ar.id, new Set(gates));
        for (let x = 0; x < gates.length; x++) for (let y = x + 1; y < gates.length; y++) {
          const P = stations[gates[x]], Q = stations[gates[y]];
          const m = ar.walk === 'around' ? walkAround(ar, P, Q).m : meters(P.lat, P.lng, Q.lat, Q.lng);
          if (m <= WALK_LINK_M || m > GATE_WALK_MAX_M) continue;
          const w = walkMin(m);
          if (!extra.has(gates[x])) extra.set(gates[x], []);
          if (!extra.has(gates[y])) extra.set(gates[y], []);
          extra.get(gates[x]).push({ to: gates[y], kind: 'walk', w, m, gate: ar.id });
          extra.get(gates[y]).push({ to: gates[x], kind: 'walk', w, m, gate: ar.id });
        }
      }
      const insideAround = new Uint8Array(N);
      for (const ar of around) stations.forEach((st, i) => { if (inside(ar, st.lat, st.lng)) insideAround[i] = 1; });
      const result = { nodes, edges, extra, wait, around, areas, gateways, insideAround };
      blockedCache.set(dis, result);
      return result;
    }
    // Walking distance between two points, going around any walk-around areas in the way.
    function walkLen(P, Q, around) {
      let m = meters(P.lat, P.lng, Q.lat, Q.lng), path = null, area = null;
      for (const ar of around || []) {
        const r = walkAround(ar, P, Q);
        if (r.path) { m += r.m - meters(P.lat, P.lng, Q.lat, Q.lng); path = path || r.path; area = area || ar; }
      }
      return { m, path, area };
    }

    // ---- planning ----
    function endpoint(p) {
      if (typeof p === 'string') { const s = byId.get(p); return s ? { station: s, id: s.id, name: s.name, lat: s.lat, lng: s.lng } : null; }
      if (p && p.id && byId.has(p.id)) return endpoint(p.id);
      if (p && Number.isFinite(p.lat) && Number.isFinite(p.lng)) return { lat: p.lat, lng: p.lng, name: p.name || 'Selected point' };
      return null;
    }
    // Ways in/out of the network from a point. Inside an area, the gateway stations around it are added too.
    function access(pt, blk) {
      // a station also counts its neighbours within a short walk (useful when its own lines are out)
      const out = pt.station
        ? [{ node: pt.station.index, m: 0 }, ...nearest(pt.lat, pt.lng, 12, 1200).filter((x) => x.station !== pt.station).map((x) => ({ node: x.station.index, m: x.meters }))]
        : nearest(pt.lat, pt.lng, 12, ACCESS_M).filter((x, i) => i < ACCESS_N || x.meters <= 1200).map((x) => ({ node: x.station.index, m: x.meters }));
      if (blk) {
        for (const ar of blk.areas) {
          if (ar.lat == null || !inside(ar, pt.lat, pt.lng)) continue;
          for (const g of blk.gateways.get(ar.id) || []) if (!out.some((x) => x.node === g)) out.push({ node: g, m: meters(pt.lat, pt.lng, stations[g].lat, stations[g].lng) });
        }
        for (const x of out) {
          const r = walkLen(pt, stations[x.node], blk.around);
          x.m = r.m; x.path = r.path;
          x.area = r.area || blk.areas.find((ar) => ar.lat != null && inside(ar, pt.lat, pt.lng) && !inside(ar, stations[x.node].lat, stations[x.node].lng));
        }
      }
      return out.filter((x) => x.m <= GATE_WALK_MAX_M);
    }
    const place = (s) => ({ id: s.id, name: s.name, lat: s.lat, lng: s.lng });
    const lineMode = (l) => lines[l].mode;

    function headsign(line, a, b) {
      const e = pathEdges[line].get(a + ',' + b);
      if (!e) return null;
      const paths = lines[line].paths, termini = lines[line].termini || [];
      let path = paths[e[0]], end = e[1] ? path[path.length - 1] : path[0];
      const seen = new Set([e[0]]);
      while (!termini.includes(end)) { // follow onto a continuing branch
        const next = paths.findIndex((p, i) => !seen.has(i) && (p[0] === end || p[p.length - 1] === end));
        if (next < 0) break;
        seen.add(next); path = paths[next];
        end = path[0] === end ? path[path.length - 1] : path[0];
      }
      return stations[end].name;
    }

    function plan(from, to, { disruptions: dis = null, avoid = true } = {}) {
      const A = endpoint(from), B = endpoint(to);
      if (!A || !B) return null;
      const blk = avoid ? blockedFor(dis) : null;
      const delays = (dis && dis.delays) || {};
      const dist = new Float64Array(M + 2).fill(Infinity), prev = new Int32Array(M + 2).fill(-1);
      const prevEdge = new Array(M + 2);
      const targetCost = new Map();
      for (const x of access(B, blk)) targetCost.set(x.node, { w: walkMin(x.m), m: x.m, path: x.path && x.path.slice().reverse(), area: x.area });
      const heap = new Heap();
      const relax = (u, v, c, edge) => { if (c < dist[v]) { dist[v] = c; prev[v] = u; prevEdge[v] = edge; heap.push(c, v); } };
      dist[SRC] = 0;
      for (const x of access(A, blk)) relax(SRC, x.node, walkMin(x.m), { kind: 'walk', m: x.m, path: x.path, area: x.area });
      const direct = blk ? walkLen(A, B, blk.around) : { m: meters(A.lat, A.lng, B.lat, B.lng) };
      if (direct.m <= DIRECT_WALK_M && !(A.station && B.station && A.station === B.station)) relax(SRC, DST, walkMin(direct.m), { kind: 'walk', m: direct.m, path: direct.path, area: direct.area });
      if (A.station && A.station === B.station) relax(SRC, DST, 0, { kind: 'walk', m: 0 });
      const aroundAreas = blk ? blk.around : [];
      const walkEdge = (u, e) => { // re-measure station walks that would cut through a walk-around area
        if (!aroundAreas.length || e.gate) return e;
        const r = walkLen(stations[u], stations[e.to], aroundAreas);
        return r.path ? { to: e.to, kind: 'walk', w: walkMin(r.m), m: r.m, path: r.path, area: r.area } : e;
      };
      while (heap.a.length) {
        const [c, u] = heap.pop();
        if (c > dist[u]) continue;
        if (u === DST) break;
        const st = u < N ? u : u < M ? nodeInfo[u - N].s : -1;
        if (st >= 0 && targetCost.has(st) && (u < N || !blk || !blk.edges.size || adj[u].every((e) => e.kind !== 'alight' || !blk.edges.has(e)))) {
          const t = targetCost.get(st); relax(u, DST, c + t.w, { kind: 'walk', m: t.m, path: t.path, area: t.area });
        }
        const list = blk && u < N && blk.extra.has(u) ? adj[u].concat(blk.extra.get(u)) : adj[u];
        for (let e of list) {
          if (blk && (blk.nodes[e.to] || blk.edges.has(e))) continue;
          if (blk && e.kind === 'walk' && !e.gate && u < N && (blk.insideAround[u] || blk.insideAround[e.to])) continue;
          if (e.kind === 'walk' && u < N) e = walkEdge(u, e);
          let w = e.w;
          if (e.kind === 'board') w = WAIT[lineMode(e.line)] + (avoid && delays[e.line] ? delays[e.line].minutes : 0) + (blk ? blk.wait.get(e.to) || 0 : 0);
          relax(u, e.to, c + w, e);
        }
      }
      if (dist[DST] === Infinity) return null;
      const seq = [];
      for (let v = DST; v !== SRC; v = prev[v]) seq.push([prev[v], v, prevEdge[v]]);
      seq.reverse();
      return buildPlan(seq, A, B, dis, blk);
    }

    function buildPlan(seq, A, B, dis, blk) {
      const delays = (dis && dis.delays) || {};
      const pt = (node) => node === SRC ? A : node === DST ? B : place(stations[node < N ? node : nodeInfo[node - N].s]);
      const legs = [];
      let lastRideEnd = null, changes = 0;
      for (const [u, v, e] of seq) {
        if (e.kind === 'walk') {
          if (!e.m) continue;
          let last = legs[legs.length - 1];
          const pts = e.path || [[pt(u).lat, pt(u).lng], [pt(v).lat, pt(v).lng]];
          if (last && last.type === 'walk') { last.to = strip(pt(v)); last.meters += e.m; last.latlngs.push(...pts.slice(1)); }
          else { last = { type: 'walk', from: strip(pt(u)), to: strip(pt(v)), meters: e.m, latlngs: pts.slice() }; legs.push(last); }
          const area = e.area || (e.gate && (dis.areas || []).find((ar) => ar.id === e.gate));
          if (area && !last.area) last.area = { id: area.id, label: area.label, walk: area.walk };
        } else if (e.kind === 'board') {
          const s = stations[u];
          if (lastRideEnd === u && legs[legs.length - 1].type === 'ride') changes++;
          const d = delays[e.line] ? delays[e.line].minutes : 0;
          legs.push({ type: 'ride', line: e.line, mode: lineMode(e.line), from: place(s), to: place(s), stops: [place(s)], minutes: 0, wait: WAIT[lineMode(e.line)], delay: d, headsign: null, _last: [s.index, s.index] });
        } else if (e.kind === 'ride') {
          const leg = legs[legs.length - 1], s = stations[nodeInfo[v - N].s];
          leg.stops.push(place(s)); leg.to = place(s); leg.minutes += e.w;
          leg._last = [nodeInfo[u - N].s, s.index];
        } else if (e.kind === 'alight') lastRideEnd = v;
      }
      let rideMinutes = 0, walkMinutes = CHANGE_WALK * changes, waitMinutes = 0;
      const rides = legs.filter((l) => l.type === 'ride');
      for (const l of legs) {
        if (l.type === 'walk') {
          l.meters = Math.round(l.meters); l.minutes = Math.round(walkMin(l.meters) * 10) / 10; walkMinutes += l.minutes;
        } else {
          l.headsign = headsign(l.line, l._last[0], l._last[1]); delete l._last;
          l.minutes = Math.round(l.minutes * 10) / 10; rideMinutes += l.minutes; waitMinutes += l.wait + l.delay;
          l.latlngs = l.stops.map((s) => [s.lat, s.lng]);
        }
      }
      // walks that start or end inside an area go "out of" / "into" it rather than around it
      for (const l of legs) if (l.type === 'walk' && l.area) {
        const ar = (dis.areas || []).find((x) => x.id === l.area.id);
        if (ar && ar.lat != null) { l.area.out = inside(ar, l.from.lat, l.from.lng); l.area.into = inside(ar, l.to.lat, l.to.lng); }
      }
      // mark gateway stations (open stations just outside an area) so the page can highlight them
      if (blk) for (const l of legs) for (const p of [l.from, l.to]) {
        const st = p.id && byId.get(p.id);
        if (st) for (const [id, set] of blk.gateways) if (set.has(st.index)) { p.gateway = (blk.areas.find((ar) => ar.id === id) || {}).label || true; break; }
      }
      const r1 = (x) => Math.round(x * 10) / 10;
      return {
        minutes: Math.round(rideMinutes + walkMinutes + waitMinutes), rideMinutes: r1(rideMinutes), walkMinutes: r1(walkMinutes),
        waitMinutes: r1(waitMinutes), transfers: Math.max(0, rides.length - 1), legs, hits: hitsFor(rides, dis, legs.filter((l) => l.type === 'walk')),
        latlngs: legs.map((l) => l.latlngs),
      };
    }
    function strip(p) { return p.id ? { id: p.id, name: p.name, lat: p.lat, lng: p.lng } : { name: p.name, lat: p.lat, lng: p.lng }; }

    // Disruptions a route runs into: closures, downed lines, areas, and delays of 3+ min. Each hit has a plain-English `text`.
    function hitsFor(rides, dis, walks) {
      if (!dis) return [];
      const hits = [];
      for (const leg of rides) {
        const down = (dis.down || {})[leg.line];
        if (down) hits.push({ kind: 'down', reason: down.reason, itemId: down.itemId, line: leg.line, stationId: null, text: `${leg.line} is not running (${down.reason})` });
        for (const s of leg.stops) {
          const c = (dis.closed || {})[leg.line + '|' + s.id];
          if (c) hits.push({ kind: 'closed', reason: c.reason, itemId: c.itemId, line: leg.line, stationId: s.id, station: s.name, at: s === leg.stops[0] ? 'from' : s === leg.stops[leg.stops.length - 1] ? 'to' : 'through', text: c.text || `${leg.line} doesn't serve ${s.name} right now` });
        }
        for (const ar of dis.areas || []) {
          const mode = leg.mode, name = MODE_NAME[mode] || leg.line;
          const inStop = leg.stops.find((s) => inside(ar, s.lat, s.lng));
          const crosses = ar.lat != null && leg.stops.some((s, k) => k && segmentHits(ar, leg.stops[k - 1], s));
          const base = { kind: 'area', areaId: ar.id, reason: ar.reason, itemId: ar.itemId, line: leg.line };
          if (ar.blocks.includes(mode) && ar.lat == null) hits.push({ ...base, stationId: null, text: `No ${name} (${ar.reason})` });
          else if (ar.blocks.includes(mode) && (inStop || crosses)) hits.push({ ...base, stationId: inStop ? inStop.id : null, station: inStop && inStop.name, text: `${leg.line} can't run through the ${ar.label} area` });
          else if (ar.stopsClosed.includes(mode)) {
            const end = [leg.from, leg.to].find((s) => inside(ar, s.lat, s.lng));
            if (end) hits.push({ ...base, stationId: end.id, station: end.name, text: `${leg.line} doesn't stop at ${end.name} (inside the ${ar.label} area)` });
          }
          if (ar.reduced && ar.reduced.modes.includes(mode) && (ar.lat == null || inStop)) hits.push({ ...base, kind: 'reduced', stationId: null, minutes: ar.reduced.minutes, text: `Reduced ${name} service: expect ~${ar.reduced.minutes} min longer waits` });
        }
        const d = (dis.delays || {})[leg.line];
        if (d && d.minutes >= 3) hits.push({ kind: 'delay', reason: d.reason, itemId: d.itemId, line: leg.line, stationId: null, minutes: d.minutes, text: d.reason });
      }
      for (const leg of walks || []) for (const ar of dis.areas || []) {
        const crosses = (a, b) => !inside(ar, a.lat, a.lng) && !inside(ar, b.lat, b.lng) && segmentHits(ar, a, b);
        if (ar.walk === 'around' && ar.lat != null && leg.latlngs.some((p, k) => k && crosses({ lat: leg.latlngs[k - 1][0], lng: leg.latlngs[k - 1][1] }, { lat: p[0], lng: p[1] }))) {
          hits.push({ kind: 'area', areaId: ar.id, reason: ar.reason, itemId: ar.itemId, line: null, stationId: null, text: `Your walk crosses the ${ar.label} area` });
        }
      }
      return hits;
    }

    const linesOf = (p) => p ? p.legs.filter((l) => l.type === 'ride').map((l) => l.line) : [];
    function compare(from, to, { disruptions: dis = null } = {}) {
      const usual = plan(from, to, { disruptions: dis, avoid: false });
      const around = plan(from, to, { disruptions: dis, avoid: true });
      const affected = !!(usual && usual.hits.length);
      const extraMinutes = usual && around ? around.minutes - usual.minutes : null;
      return { usual, around, affected, extraMinutes, summary: summarize(usual, around, affected, extraMinutes) };
    }
    const walkHow = (a) => (a.out ? 'out of' : a.into ? 'into' : a.walk === 'around' ? 'around' : 'across');
    // "walk 17 min around the X area to Lenbachplatz, then take 19 to Hauptbahnhof"
    function describe(p) {
      const parts = [];
      for (const l of p.legs) {
        if (l.type === 'walk') {
          if (l.area) parts.push(`walk ${Math.round(l.minutes)} min ${walkHow(l.area)} the ${l.area.label} area to ${l.to.name}`);
          else if (l.meters >= 300) parts.push(`walk ${Math.round(l.minutes)} min to ${l.to.name}`);
        } else parts.push(`take ${l.line} to ${l.to.name}`);
      }
      const text = parts.join(', then ') || 'walk';
      return text[0].toUpperCase() + text.slice(1);
    }
    function summarize(usual, around, affected, extra) {
      if (!usual) return 'No route found between these places.';
      const lu = linesOf(usual);
      const how = (ls) => ls.length ? ls.join(' → ') : 'walking';
      if (!affected) return `No known disruptions on your route (${how(lu)}, about ${usual.minutes} min).`;
      const hard = usual.hits.find((h) => h.kind !== 'delay' && h.kind !== 'reduced');
      let problem;
      if (!hard) problem = `Your usual route is running late: ${usual.hits.map((h) => h.text || h.reason).join('; ')}.`;
      else if (hard.kind === 'area') problem = `Your usual route is affected: ${hard.text}.`;
      else if (hard.kind === 'down') problem = `Your usual route uses ${hard.line}, which is down right now (${hard.reason}).`;
      else problem = `Your usual route uses ${hard.line} ${hard.at} ${hard.station}, which isn't served right now.`;
      if (!around) return `${problem} No way around it found on rail or on foot.`;
      const diff = extra > 0 ? `about ${extra} min longer than usual` : extra < 0 ? `about ${-extra} min shorter than usual` : 'about the same time as usual';
      const sameRoute = JSON.stringify(usual.legs.map((l) => [l.type, l.line, l.from.name, l.to.name])) === JSON.stringify(around.legs.map((l) => [l.type, l.line, l.from.name, l.to.name]));
      if (sameRoute) return `${problem} It's still the best option: ${diff}.`;
      return `${problem} ${describe(around)}: ${diff}.`;
    }

    return { stations, station: (id) => byId.get(id) || null, search, nearest, disruptions, plan, compare, walkHow, inside: (area, lat, lng) => inside(area, lat, lng) };
  }

  const api = Object.freeze({ createRouter, walkAround });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TransportGapsRouter = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('../extension/data/lines.js');
const { createRouter, walkAround } = require('../extension/router.js');
const LINES = globalThis.TransportGapsLines;
const router = createRouter(LINES);

const MARIENPLATZ = 'de:09162:2';
const FREIHEIT = 'de:09162:500';
const HBF = 'de:09162:100';
const OSTBAHNHOF = 'de:09162:5';
const NOW = new Date('2026-11-30T17:00:00Z');
const rides = (plan) => plan.legs.filter((l) => l.type === 'ride');

function closureItem(extra = {}) {
  return {
    id: 'test-freiheit', status: 'live', severity: 2, title: 'U3/U6: Münchner Freiheit not served',
    lines: [{ label: 'U3', mode: 'ubahn' }, { label: 'U6', mode: 'ubahn' }],
    stops: [{ id: FREIHEIT, name: 'Münchner Freiheit', lat: 48.161962, lng: 11.586497, role: 'closed' }],
    start: '2026-11-30T16:00:00.000Z', end: '2026-11-30T20:00:00.000Z', ...extra,
  };
}

test('search is fuzzy and umlaut-insensitive', () => {
  assert.equal(router.search('marienpl')[0].id, MARIENPLATZ);
  assert.equal(router.search('munchner frei')[0].id, FREIHEIT);
  assert.equal(router.search('Münchner Freiheit')[0].id, FREIHEIT);
  assert.ok(router.search('hbf').some((s) => s.id === HBF));
  assert.ok(router.search('hauptbahnhof').some((s) => s.id === HBF));
  assert.equal(router.search('ost')[0].id, OSTBAHNHOF);
  assert.deepEqual(router.search(''), []);
});

test('nearest returns close stations with walk times', () => {
  const near = router.nearest(48.1373, 11.5755);
  assert.equal(near[0].station.id, MARIENPLATZ);
  assert.ok(near[0].meters < 300 && near[0].walkMinutes < 6);
  assert.deepEqual(router.nearest(0, 0), []);
});

test('Marienplatz -> Münchner Freiheit is a direct U3/U6 ride', () => {
  const plan = router.plan(MARIENPLATZ, FREIHEIT);
  assert.equal(plan.transfers, 0);
  assert.ok(['U3', 'U6'].includes(rides(plan)[0].line));
  assert.ok(plan.minutes > 5 && plan.minutes < 20);
  assert.equal(rides(plan)[0].stops[0].id, MARIENPLATZ);
  assert.ok(rides(plan)[0].headsign);
});

test('Hauptbahnhof -> Ostbahnhof uses the S-Bahn trunk', () => {
  const plan = router.plan(HBF, OSTBAHNHOF);
  assert.equal(plan.transfers, 0);
  assert.equal(rides(plan)[0].mode, 'sbahn');
  assert.equal(plan.latlngs.length, plan.legs.length);
});

test('closures are found, reported and routed around', () => {
  const dis = router.disruptions([closureItem()], [], NOW);
  assert.ok(dis.closed[`U3|${FREIHEIT}`] && dis.closed[`U6|${FREIHEIT}`]);
  const result = router.compare(MARIENPLATZ, FREIHEIT, { disruptions: dis });
  assert.ok(result.affected);
  assert.ok(result.usual.hits.some((h) => h.kind === 'closed' && h.stationId === FREIHEIT && h.itemId === 'test-freiheit'));
  assert.ok(result.around);
  for (const leg of rides(result.around)) {
    if (leg.line === 'U3' || leg.line === 'U6') assert.ok(!leg.stops.some((s) => s.id === FREIHEIT));
  }
  assert.equal(result.around.hits.filter((h) => h.kind === 'closed').length, 0);
  assert.ok(result.extraMinutes >= 0);
  assert.match(result.summary, /Münchner Freiheit/);
});

test('inactive or non-routable items are ignored', () => {
  const later = router.disruptions([closureItem({ start: '2026-11-30T19:00:00.000Z' })], [], NOW);
  const expected = router.disruptions([closureItem({ status: 'expected' })], [], NOW);
  const over = router.disruptions([closureItem({ end: '2026-11-30T16:30:00.000Z' })], [], NOW);
  for (const d of [later, expected, over]) assert.deepEqual(d.closed, {});
});

test('closed stops of an announced curated event are routed around', () => {
  const dis = router.disruptions([closureItem({ status: 'announced' })], [], NOW);
  assert.ok(dis.closed[`U6|${FREIHEIT}`]);
});

test('summary reads naturally when the detour takes the same time', () => {
  const dis = router.disruptions([], [{ label: 'U6', avg: 10, cancelled: 0, status: 'late' }], NOW);
  const { summary } = router.compare(MARIENPLATZ, router.search('studentenstadt', 1)[0].id, { disruptions: dis });
  assert.doesNotMatch(summary, /same time than|than usual than/);
  assert.match(summary, /(as|than) usual\.$/);
});

test('a fully-down line is avoided', () => {
  const item = { id: 'down-s', status: 'live', severity: 3, title: 'S-Bahn trunk closed', stops: [],
    lines: Object.keys(LINES.lines).filter((l) => LINES.lines[l].mode === 'sbahn').map((label) => ({ label, mode: 'sbahn' })) };
  const dis = router.disruptions([item], [], NOW);
  assert.ok(dis.down.S8);
  const result = router.compare(HBF, OSTBAHNHOF, { disruptions: dis });
  assert.ok(result.affected);
  assert.ok(result.around);
  assert.ok(rides(result.around).every((l) => !dis.down[l.line]));
});

test('live delays become per-line penalties', () => {
  const dis = router.disruptions([], [{ label: 'U3', mode: 'ubahn', status: 'disrupted', avg: 3, cancelled: 1 }], NOW);
  assert.equal(dis.delays.U3.minutes, 12);
  assert.match(dis.delays.U3.reason, /U3/);
  const plan = router.plan(MARIENPLATZ, FREIHEIT, { disruptions: dis });
  assert.equal(rides(plan)[0].line, 'U6');
});

test('plans from coordinates, walking only when short', () => {
  const plan = router.plan({ lat: 48.1500, lng: 11.5800, name: 'Home' }, OSTBAHNHOF);
  assert.ok(plan && plan.legs[0].type === 'walk' && plan.legs[0].from.name === 'Home');
  const short = router.plan({ lat: 48.1373, lng: 11.5755 }, { lat: 48.1380, lng: 11.5770 });
  assert.ok(short.legs.every((l) => l.type === 'walk'));
});

test('no route returns null instead of throwing', () => {
  assert.equal(router.plan({ lat: 0, lng: 0 }, MARIENPLATZ), null);
  assert.equal(router.plan('not-a-station', MARIENPLATZ), null);
  const dis = router.disruptions([closureItem()], [], NOW);
  assert.ok(router.compare(MARIENPLATZ, FREIHEIT, { disruptions: dis }).summary);
});

test('plan is fast', () => {
  const t = performance.now();
  for (let i = 0; i < 20; i++) router.plan('de:09162:10', 'de:09178:3240');
  assert.ok((performance.now() - t) / 20 < 20);
});

// ---------- strikes, areas and gateways ----------
const station = (name) => router.search(name, 1)[0];
const strikeItem = { id: 'test-strike', cause: 'strike', status: 'announced', severity: 3, title: 'Warning strike: U-Bahn and tram', lines: [], modes: ['ubahn', 'tram', 'bus'] };
const marchItem = { id: 'test-march', cause: 'protest', status: 'demo', severity: 2, title: 'Demonstration march', place: 'Odeonsplatz', location: { lat: 48.1429, lng: 11.5777 }, lines: [],
  area: { radiusM: 500, label: 'Odeonsplatz', blocks: ['tram', 'bus'], stopsClosed: ['ubahn'], walk: 'around' } };
const zoneItem = { id: 'test-zone', cause: 'strike', status: 'demo', severity: 3, title: 'Old town closed', place: 'Altstadt', location: { lat: 48.1372, lng: 11.5755 }, lines: [],
  area: { radiusM: 900, label: 'old town', blocks: ['ubahn', 'sbahn', 'tram'], walk: 'through' } };
test('walkAround goes around a circle along tangents and the edge', () => {
  const area = { lat: 48.137, lng: 11.575, radiusM: 500 };
  const east = (m) => ({ lat: 48.137, lng: 11.575 + m / (111320 * Math.cos(48.137 * Math.PI / 180)) });
  const r = walkAround(area, east(-1000), east(1000));
  const expected = 2 * Math.sqrt(1000 ** 2 - 500 ** 2) + 500 * (Math.PI - 2 * Math.acos(0.5));
  assert.ok(Math.abs(r.m - expected) < 15, `${r.m} vs ${expected}`);
  assert.ok(r.path.length > 4);
  const clear = walkAround(area, { lat: 48.15, lng: 11.55 }, { lat: 48.15, lng: 11.6 });
  assert.equal(clear.path, null);
});

test('a network-wide strike takes out U-Bahn and tram but keeps the S-Bahn', () => {
  const dis = router.disruptions([strikeItem], [], new Date());
  assert.equal(dis.areas.length, 1);
  const r = router.compare(station('Marienplatz').id, station('Münchner Freiheit').id, { disruptions: dis });
  assert.ok(r.affected);
  assert.ok(r.usual.hits.some((h) => h.kind === 'area'));
  assert.ok(rides(r.around).every((l) => l.mode === 'sbahn'));
  const s = router.compare(station('Pasing').id, station('Giesing').id, { disruptions: dis });
  assert.ok(!s.affected, 'S-Bahn trip is not affected');
});

test('a strike announced for another day only counts on that day', () => {
  const thursday = { ...strikeItem, start: '2030-01-10T02:00:00Z', end: '2030-01-10T22:00:00Z' };
  assert.equal(router.disruptions([thursday], [], new Date('2030-01-08T08:00:00Z')).areas.length, 0);
  assert.equal(router.disruptions([thursday], [], new Date('2030-01-10T08:00:00Z'), { planned: true }).areas.length, 1);
});

test('U-Bahn passes under a protest area but does not stop inside it', () => {
  const dis = router.disruptions([marchItem], [], new Date());
  const through = router.compare(station('Universität').id, station('Marienplatz').id, { disruptions: dis });
  assert.ok(!through.affected, 'passing through Odeonsplatz underground is fine');
  const out = router.compare(station('Odeonsplatz').id, station('Hauptbahnhof').id, { disruptions: dis });
  assert.ok(out.affected);
  const first = out.around.legs[0];
  assert.equal(first.type, 'walk', 'starts by walking out of the area');
  assert.ok(first.area && first.area.label === 'Odeonsplatz');
  for (const l of rides(out.around)) for (const p of [l.from, l.to]) assert.ok(!router.inside(dis.areas[0], p.lat, p.lng), `${l.line} stops at ${p.name} inside the area`);
});

test('walks around a walk-around area never cut through it', () => {
  const dis = router.disruptions([marchItem], [], new Date());
  const ar = dis.areas[0];
  const p = router.plan(station('Odeonsplatz').id, station('Hauptbahnhof').id, { disruptions: dis });
  for (const l of p.legs.filter((x) => x.type === 'walk')) {
    // you may start inside (walking out), but once outside the walk never goes back in
    let left = false;
    for (const [lat, lng] of l.latlngs) {
      const isIn = router.inside({ ...ar, radiusM: ar.radiusM * 0.98 }, lat, lng);
      if (!isIn) left = true;
      else assert.ok(!left, 'walk re-enters the area');
    }
    assert.ok(left);
  }
});

test('gateway stations link both sides of a closed zone', () => {
  const dis = router.disruptions([zoneItem], [], new Date());
  const ar = dis.areas[0];
  const r = router.compare(station('Hauptbahnhof').id, station('Ostbahnhof').id, { disruptions: dis });
  assert.ok(r.affected && r.around);
  for (const l of rides(r.around)) for (const s of l.stops) assert.ok(!router.inside(ar, s.lat, s.lng), `${l.line} runs through ${s.name}`);
  const gate = r.around.legs.find((l) => l.type === 'walk' && l.area);
  assert.ok(gate, 'uses a walk across the zone between gateways');
  assert.ok(r.around.legs.some((l) => l.from.gateway || l.to.gateway), 'gateway stations are marked');
  assert.match(r.summary, /old town/);
});

test('live closures from departure checks force a replan', () => {
  const dis = router.disruptions([], [], new Date());
  const before = router.plan(MARIENPLATZ, FREIHEIT, { disruptions: dis });
  const leg = rides(before)[0];
  const extra = { ...dis, closed: { ...dis.closed, [`${leg.line}|${leg.from.id}`]: { line: leg.line, stationId: leg.from.id, station: leg.from.name, reason: 'no departures (live)', itemId: null } } };
  const after = router.plan(MARIENPLATZ, FREIHEIT, { disruptions: extra });
  assert.ok(!rides(after).some((l) => l.line === leg.line && l.from.id === leg.from.id));
});

test('planning with areas stays fast', () => {
  const dis = router.disruptions([marchItem, zoneItem], [], new Date());
  router.plan(station('Pasing').id, station('Max-Weber-Platz').id, { disruptions: dis });
  const t = performance.now();
  for (let i = 0; i < 20; i++) router.compare(station('Pasing').id, station('Max-Weber-Platz').id, { disruptions: dis });
  assert.ok((performance.now() - t) / 20 < 40);
});

test('suggested walks never hop through a walk-around area via stations inside it', () => {
  const dis = router.disruptions([marchItem, strikeItem], [], new Date());
  for (const [a, b] of [['Kammerspiele', 'Lenbachplatz'], ['Maxmonument', 'Karolinenplatz'], ['Isartor', 'Pinakotheken']]) {
    const r = router.compare(station(a).id, station(b).id, { disruptions: dis });
    assert.ok(r.around, `${a} → ${b} has a route`);
    assert.equal(r.around.hits.filter((h) => h.kind === 'area').length, 0, `${a} → ${b}: ${r.around.hits.map((h) => h.text).join('; ')}`);
  }
});

test('an area without a place is ignored unless it is a strike', () => {
  const noPlace = { ...marchItem, location: null, area: { blocks: ['tram'] } };
  assert.equal(router.disruptions([noPlace], [], new Date()).areas.length, 0);
});

test('planning another day ignores today\'s live notices', () => {
  const live = { id: 'live-u3', status: 'live', severity: 3, title: 'U3 down', stops: [], lines: [{ label: 'U3', mode: 'ubahn' }] };
  assert.ok(router.disruptions([live], [], new Date()).down.U3);
  assert.equal(router.disruptions([live], [], new Date(), { planned: true }).down.U3, undefined);
});

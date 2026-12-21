// End-to-end smoke test against a running server: real sockets for TV, admin and a station.
// Measures station-event -> TV-patch latency. Usage: ADMIN_PIN=xxxx npx tsx scripts/smoke.ts [host:port]
import WebSocket from 'ws';
import { TASKS } from '../src/shared/constants';

const host = process.argv[2] ?? 'localhost:3000';
const pin = process.env.ADMIN_PIN ?? '1234';

function open(q: string): Promise<WebSocket> {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`ws://${host}/ws?${q}`);
    ws.once('open', () => res(ws));
    ws.once('error', rej);
  });
}

type Msg = Record<string, any>;
function collect(ws: WebSocket) {
  const msgs: Msg[] = [];
  const waiters: { pred: (m: Msg) => boolean; res: (m: Msg) => void }[] = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    m._at = performance.now();
    msgs.push(m);
    for (const w of [...waiters]) if (w.pred(m)) (waiters.splice(waiters.indexOf(w), 1), w.res(m));
  });
  return {
    msgs,
    next: (pred: (m: Msg) => boolean, ms = 3000) =>
      new Promise<Msg>((res, rej) => {
        const found = msgs.find(pred);
        if (found) return res(found);
        waiters.push({ pred, res });
        setTimeout(() => rej(new Error('timeout')), ms);
      }),
  };
}

let id = 1;
const results: string[] = [];
const admin = await open(`role=admin&pin=${pin}`);
const A = collect(admin);
let adminView: Msg = (await A.next((m) => m.t === 'snapshot')).view;
admin.on('message', (d) => {
  const m = JSON.parse(d.toString());
  if (m.t === 'patch') for (const op of m.ops) setPath(adminView, op);
});
function setPath(o: Msg, op: { p: (string | number)[]; v?: unknown; x?: 1 }) {
  if (op.p.length === 0) return void (adminView = op.v as Msg);
  let cur = o;
  for (const k of op.p.slice(0, -1)) cur = cur[k] ??= {};
  const last = op.p[op.p.length - 1];
  if (op.x) delete cur[last];
  else cur[last] = op.v;
}
async function act(action: Msg) {
  const myId = id++;
  admin.send(JSON.stringify({ t: 'admin', id: myId, action }));
  const r = await A.next((m) => m.t === 'result' && m.id === myId);
  if (!r.ok) throw new Error(`${action.a}: ${r.error}`);
}

await act({ a: 'reset' });
for (const p of adminView.players) await act({ a: 'removePlayer', id: p.id });
for (let i = 1; i <= 8; i++) await act({ a: 'addPlayer', name: `Smoke${i}`, uid: `5A0${i}` });
await act({ a: 'settings', patch: { roleRevealSec: 2 } });
results.push(`registered ${adminView.players.length} players`);

const tv = await open('role=tv');
const T = collect(tv);
await T.next((m) => m.t === 'snapshot');
const stationIds = Object.keys(TASKS).map((k) => TASKS[k as keyof typeof TASKS].stationId);
const stations = new Map<string, { ws: WebSocket; c: ReturnType<typeof collect> }>();
for (const sid of stationIds) {
  const ws = await open(`role=station&id=${sid}`);
  const c = collect(ws);
  ws.send(JSON.stringify({ type: 'hello', stationId: sid, room: TASKS[Object.keys(TASKS).find((k) => TASKS[k as keyof typeof TASKS].stationId === sid) as keyof typeof TASKS].room, fw: 'smoke' }));
  stations.set(sid, { ws, c });
}
await new Promise((r) => setTimeout(r, 300));
results.push(`stations online: ${Object.values(adminView.stations).filter((s: any) => s.online).length}/${Object.keys(adminView.stations).length}`);

await act({ a: 'start' });
await new Promise((r) => setTimeout(r, 2300));
results.push(`phase after reveal: ${adminView.phase}`);

// Latency: station taskComplete -> TV patch that bumps progress.
const lat: number[] = [];
const crew = adminView.players.filter((p: Msg) => p.role === 'crew');
let n = 0;
for (const p of crew) {
  for (const t of p.tasks) {
    const sid = TASKS[t.id as keyof typeof TASKS].stationId;
    const { ws, c } = stations.get(sid)!;
    const eventId = `smoke-${n++}`;
    const before = T.msgs.length;
    const t0 = performance.now();
    ws.send(JSON.stringify({ type: 'taskComplete', stationId: sid, playerId: p.uid, taskId: t.id, eventId, seq: n }));
    const patch = await T.next((m) => m.t === 'patch' && T.msgs.indexOf(m) >= before && m.ops.some((o: Msg) => o.p[0] === 'progress' || o.p[0] === 'phase'));
    lat.push(patch._at - t0);
    const ack = await c.next((m) => m.type === 'ack' && m.eventId === eventId);
    if (!ack.ok) throw new Error(`ack failed: ${ack.error}`);
    // Duplicate: must be ignored.
    if (n === 1) {
      ws.send(JSON.stringify({ type: 'taskComplete', stationId: sid, playerId: p.uid, taskId: t.id, eventId, seq: n }));
      const dup = await c.next((m) => m.type === 'ack' && m.eventId === eventId && m.duplicate);
      results.push(`duplicate eventId acked as duplicate: ${dup.duplicate === true}`);
    }
  }
}
lat.sort((a, b) => a - b);
const tvSizes = T.msgs.filter((m) => m.t === 'patch').map((m) => JSON.stringify({ ...m, _at: undefined }).length);
results.push(`tasks completed: ${n}, final phase: ${adminView.phase}, winner: ${adminView.result?.winner} (${adminView.result?.reason})`);
results.push(`station->TV latency ms: p50=${lat[Math.floor(lat.length / 2)].toFixed(1)} p95=${lat[Math.floor(lat.length * 0.95)].toFixed(1)} max=${lat[lat.length - 1].toFixed(1)}`);
results.push(`TV patch size bytes: avg=${Math.round(tvSizes.reduce((a, b) => a + b, 0) / tvSizes.length)} max=${Math.max(...tvSizes)}`);

// HTTP fallback.
const r = await fetch(`http://${host}/api/station-event`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ type: 'heartbeat', stationId: 'cafeteria-button', eventId: 'http-1' }),
}).then((x) => x.json());
results.push(`HTTP fallback: ok=${r.ok} replies=${r.replies.map((x: Msg) => x.type).join(',')}`);

console.log(results.map((l) => `  ✓ ${l}`).join('\n'));
await act({ a: 'reset' });
process.exit(0);

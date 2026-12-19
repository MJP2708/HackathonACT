// Custom server: Next.js pages + a WebSocket endpoint (/ws) + station HTTP fallback, on one port.
// Runs on the game laptop on the local router. Not designed for serverless hosting.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import next from 'next';
import { WebSocketServer, type WebSocket } from 'ws';
import { HEARTBEAT_MS } from './src/shared/constants';
import { GameEngine } from './src/server/engine';
import { Hub } from './src/server/hub';
import { allLanIps, lanIp } from './src/server/net';
import { createPersister } from './src/server/persist';

const dev = process.env.NODE_ENV !== 'production';
const port = Number(process.env.PORT ?? 3000);
const host = process.env.PUBLIC_HOST ?? lanIp();
const adminPin = process.env.ADMIN_PIN ?? '1234';
if (!process.env.ADMIN_PIN) console.warn('[server] ADMIN_PIN not set, using default "1234". Set it before event day.');

const app = next({ dev, hostname: '0.0.0.0', port });
const handle = app.getRequestHandler();

const engine = new GameEngine();
const persist = createPersister(process.env.DATABASE_URL);
const hub = new Hub({ engine, adminPin, publicBase: `http://${host}:${port}`, persist });

function readJson(req: IncomingMessage, limit = 8192): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('too-large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('bad-json'));
      }
    });
    req.on('error', reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function api(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  if (path === '/api/station-event') {
    if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'POST only' }), true;
    try {
      const body = await readJson(req);
      const out = hub.stationEvent(null, body, 'http');
      json(res, out.ok ? 200 : 400, out);
    } catch (e) {
      json(res, 400, { ok: false, error: (e as Error).message, replies: [] });
    }
    return true;
  }
  if (path === '/api/join') {
    if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'POST only' }), true;
    try {
      const body = (await readJson(req)) as { code?: string; name?: string };
      const r = hub.join(String(body.code ?? ''), String(body.name ?? ''));
      json(res, r.ok ? 200 : 400, r);
    } catch (e) {
      json(res, 400, { ok: false, error: (e as Error).message });
    }
    return true;
  }
  if (path === '/api/health') {
    json(res, 200, { ok: true, phase: engine.s.phase, clients: hub.clientCounts(), persistence: persist.status(), lan: allLanIps() });
    return true;
  }
  return false;
}

await app.prepare();
const nextUpgrade = app.getUpgradeHandler();

const server = createServer(async (req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  if (path.startsWith('/api/') && (await api(req, res, path))) return;
  void handle(req, res);
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024, perMessageDeflate: false });
const aliveMap = new WeakMap<WebSocket, boolean>();

server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
  const url = new URL(req.url ?? '/', 'http://local');
  if (url.pathname !== '/ws') return void nextUpgrade(req, socket, head); // Next dev HMR
  wss.handleUpgrade(req, socket, head, (ws) => {
    const client = hub.connect(ws, url.searchParams);
    if (!client) return;
    aliveMap.set(ws, true);
    ws.on('pong', () => aliveMap.set(ws, true));
    ws.on('message', (data) => {
      aliveMap.set(ws, true);
      hub.message(client, data.toString());
    });
    ws.on('close', () => hub.disconnect(client));
    ws.on('error', () => hub.disconnect(client));
  });
});

// Protocol-level heartbeat: ping every 5 s, drop sockets that missed two.
const missed = new WeakMap<WebSocket, number>();
setInterval(() => {
  for (const ws of wss.clients) {
    if (aliveMap.get(ws)) missed.set(ws, 0);
    else missed.set(ws, (missed.get(ws) ?? 0) + 1);
    if ((missed.get(ws) ?? 0) >= 2) {
      ws.terminate();
      continue;
    }
    aliveMap.set(ws, false);
    ws.ping();
  }
}, HEARTBEAT_MS);

// Game clock: timers, station timeouts, and broadcast of time-dependent state.
setInterval(() => hub.tick(), 100);

server.listen(port, '0.0.0.0', () => {
  console.log(`\n  Space Mission server ${dev ? '(dev)' : '(production)'}`);
  console.log(`  TV:        http://${host}:${port}/tv`);
  console.log(`  Admin:     http://${host}:${port}/admin   (PIN from ADMIN_PIN)`);
  console.log(`  Players:   http://${host}:${port}/play`);
  console.log(`  Simulator: http://${host}:${port}/sim`);
  console.log(`  Stations:  ws://${host}:${port}/ws?role=station&id=<stationId>\n`);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    console.log('\n[server] shutting down, flushing persistence...');
    await Promise.race([persist.flush(), new Promise((r) => setTimeout(r, 3000))]);
    process.exit(0);
  });
}

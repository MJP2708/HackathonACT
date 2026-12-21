// Connection hub: authenticates sockets, routes station/admin/player messages into the engine,
// and broadcasts per-channel views as small patches (full snapshot on (re)connect).
import { STATION_BY_ID, receivesSabotageAlerts } from '../shared/constants';
import { diff, toJson } from '../shared/patch';
import { LED_COLORS, StationToServer, type ServerToStation } from '../shared/protocol';
import { ClientMessage, type AdminAction, type LogEntry, type PersistenceStatus, type PlayerAction, type ServerMessage } from '../shared/views';
import type { GameEngine, Result } from './engine';
import { projectAdmin, projectPlayer, projectTv } from './projection';

/** Minimal socket surface (ws.WebSocket satisfies it; tests use fakes). */
export interface Sock {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  readonly readyState: number;
}

export interface Persister {
  enqueue(entry: LogEntry): void;
  status(): PersistenceStatus;
}

type Kind = 'tv' | 'admin' | 'player' | 'station';

export interface Client {
  id: number;
  sock: Sock;
  kind: Kind;
  channel: string;
  playerId?: string;
  stationId?: string;
  synced: boolean;
}

export interface HubOptions {
  engine: GameEngine;
  adminPin: string;
  /** e.g. "http://192.168.1.20:3000" */
  publicBase: string;
  persist?: Persister;
  now?: () => number;
}

const NULL_PERSIST: Persister = {
  enqueue() {},
  status: () => ({ enabled: false, queued: 0, dropped: 0, lastError: null, lastFlushAt: null, written: 0 }),
};

const OPEN = 1;
const DEDUPE_SIZE = 256;
const LOG_RING = 300;

export class Hub {
  readonly engine: GameEngine;
  readonly clients = new Set<Client>();
  private channels = new Map<string, { view: unknown; seq: number }>();
  private seen = new Map<string, Map<string, Result>>();
  private httpPending = new Map<string, ServerToStation[]>();
  private lastLocked = new Map<string, boolean>();
  private logRing: LogEntry[] = [];
  private nextId = 1;
  private opts: HubOptions;
  private persist: Persister;
  now: () => number;

  constructor(opts: HubOptions) {
    this.opts = opts;
    this.engine = opts.engine;
    this.persist = opts.persist ?? NULL_PERSIST;
    this.now = opts.now ?? Date.now;
  }

  get joinUrl() {
    return `${this.opts.publicBase}/play?code=${this.engine.s.code}`;
  }

  // ---------- connections ----------

  /** Register a socket from /ws?role=...; returns null (and closes) if rejected. */
  connect(sock: Sock, params: URLSearchParams): Client | null {
    const role = params.get('role');
    const now = this.now();
    const reject = (code: number, reason: string) => {
      this.sendRaw(sock, { t: 'bye', reason });
      sock.close(code, reason);
      return null;
    };
    let client: Client;
    const id = this.nextId++;
    switch (role) {
      case 'tv':
        client = { id, sock, kind: 'tv', channel: 'tv', synced: false };
        break;
      case 'admin':
        if (params.get('pin') !== this.opts.adminPin) return reject(4001, 'bad-pin');
        client = { id, sock, kind: 'admin', channel: 'admin', synced: false };
        break;
      case 'player': {
        if (!this.engine.s.settings.phoneClients) return reject(4003, 'phones-disabled');
        const p = this.engine.playerByToken(params.get('token') ?? '');
        if (!p) return reject(4003, 'unknown-player');
        p.connected++;
        this.engine.version++;
        client = { id, sock, kind: 'player', channel: `player:${p.id}`, playerId: p.id, synced: false };
        break;
      }
      case 'station': {
        const sid = params.get('id') ?? '';
        if (!STATION_BY_ID[sid]) return reject(4004, 'unknown-station');
        if (this.engine.s.stations[sid].kicked) return reject(4005, 'kicked');
        // Newest connection for a station wins (e.g. firmware reboot, or sim taking over).
        for (const c of this.clients) {
          if (c.kind === 'station' && c.stationId === sid) {
            this.clients.delete(c);
            c.sock.close(4000, 'replaced');
          }
        }
        client = { id, sock, kind: 'station', channel: `station:${sid}`, stationId: sid, synced: true };
        this.clients.add(client);
        this.engine.setStationSocket(sid, true, now);
        this.sendStationBaseline(client);
        this.flush();
        return client;
      }
      default:
        return reject(4000, 'bad-role');
    }
    this.clients.add(client);
    this.sendRaw(sock, { t: 'hello', channel: client.channel, serverNow: now, playerId: client.playerId });
    if (client.kind === 'admin') this.sendRaw(sock, { t: 'log', entries: this.logRing, reset: true });
    this.flush();
    return client;
  }

  disconnect(client: Client) {
    if (!this.clients.delete(client)) return;
    const now = this.now();
    if (client.kind === 'player') {
      const p = this.engine.player(client.playerId);
      if (p) p.connected = Math.max(0, p.connected - 1);
      this.engine.version++;
    }
    if (client.kind === 'station' && client.stationId) this.engine.setStationSocket(client.stationId, false, now);
    this.flush();
  }

  message(client: Client, raw: string) {
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return this.sendRaw(client.sock, { t: 'result', ok: false, error: 'bad-json' });
    }
    if (client.kind === 'station') {
      const out = this.stationEvent(client.stationId!, data, 'ws');
      for (const m of out.replies) this.sendRaw(client.sock, m);
      this.flush();
      return;
    }
    const parsed = ClientMessage.safeParse(data);
    if (!parsed.success) return this.sendRaw(client.sock, { t: 'result', ok: false, error: 'bad-message' });
    const msg = parsed.data;
    switch (msg.t) {
      case 'ping':
        return this.sendRaw(client.sock, { t: 'pong', ts: msg.ts, serverNow: this.now() });
      case 'resync':
        client.synced = false;
        return this.flush();
      case 'admin': {
        if (client.kind !== 'admin') return this.sendRaw(client.sock, { t: 'result', id: msg.id, ok: false, error: 'forbidden' });
        const r = this.adminAction(msg.action);
        this.sendRaw(client.sock, { t: 'result', id: msg.id, ...r });
        return this.flush();
      }
      case 'player': {
        if (client.kind !== 'player') return this.sendRaw(client.sock, { t: 'result', id: msg.id, ok: false, error: 'forbidden' });
        const r = this.playerAction(client.playerId!, msg.action);
        this.sendRaw(client.sock, { t: 'result', id: msg.id, ...r });
        return this.flush();
      }
    }
  }

  // ---------- actions ----------

  join(code: string, name: string): { ok: true; token: string; playerId: string } | { ok: false; error: string } {
    if (!this.engine.s.settings.phoneClients) return { ok: false, error: 'phones-disabled' };
    const r = this.engine.join(code, name, this.now());
    this.flush();
    if (!r.ok) return r;
    return { ok: true, token: r.player.token, playerId: r.player.id };
  }

  playerAction(playerId: string, a: PlayerAction): Result {
    const now = this.now();
    const e = this.engine;
    switch (a.a) {
      case 'vote':
        return e.vote(playerId, a.target, now);
      case 'sabotage':
        return e.triggerSabotage(a.kind, playerId, now);
      case 'iDied':
        return e.markDead(playerId, now, 'self');
    }
  }

  adminAction(a: AdminAction): Result {
    const now = this.now();
    const e = this.engine;
    switch (a.a) {
      case 'addPlayer': {
        const r = e.addPlayer(a.name, a.uid, now);
        return r.ok ? { ok: true } : r;
      }
      case 'updatePlayer':
        return e.updatePlayer(a.id, { name: a.name, uid: a.uid, color: a.color }, now);
      case 'removePlayer':
        return e.removePlayer(a.id, now);
      case 'settings':
        return e.updateSettings(a.patch, now);
      case 'start':
        return e.startGame(now);
      case 'reset':
        return e.resetGame(now);
      case 'newCode':
        return e.newCode(now);
      case 'forceMeeting':
        return e.forceMeeting(now);
      case 'advance':
        return e.advance(now);
      case 'markDead':
        return e.markDead(a.id, now, 'admin', a.killerId);
      case 'endMeeting':
        return e.endMeeting(now);
      case 'revive':
        return e.revive(a.id, now);
      case 'sabotage':
        return e.triggerSabotage(a.kind, 'admin', now);
      case 'clearSabotage':
        return e.clearSabotage(now);
      case 'kickStation': {
        const r = e.setStationKicked(a.id, true, now);
        for (const c of this.clients) {
          if (c.kind === 'station' && c.stationId === a.id) {
            this.clients.delete(c);
            c.sock.close(4005, 'kicked');
          }
        }
        return r;
      }
      case 'unkickStation':
        return e.setStationKicked(a.id, false, now);
      case 'audio':
        return e.setAudio({ muted: a.muted, volume: a.volume });
      case 'actAs':
        return this.playerAction(a.playerId, a.action);
      case 'endGame':
        return e.adminEndGame(a.winner, now);
    }
  }

  /**
   * One station event (from WebSocket or the HTTP fallback). Idempotent by eventId.
   * Returns messages to send back to that station.
   */
  stationEvent(socketStationId: string | null, data: unknown, via: 'ws' | 'http'): { ok: boolean; error?: string; replies: ServerToStation[] } {
    const parsed = StationToServer.safeParse(data);
    if (!parsed.success) return { ok: false, error: 'invalid-message', replies: [] };
    const msg = parsed.data;
    const stationId = socketStationId ?? msg.stationId;
    if (!stationId || !STATION_BY_ID[stationId]) return { ok: false, error: 'unknown-station', replies: [] };
    if ('stationId' in msg && msg.stationId && msg.stationId !== stationId) return { ok: false, error: 'station-mismatch', replies: [] };
    const now = this.now();
    const e = this.engine;
    if (e.s.stations[stationId].kicked) return { ok: false, error: 'kicked', replies: [] };
    e.touchStation(stationId, now, via, msg.seq, msg.type === 'heartbeat' ? msg.rssi : undefined);

    const replies: ServerToStation[] = [];
    let result: Result;
    let duplicate = false;
    const seen = this.seen.get(stationId) ?? new Map<string, Result>();
    this.seen.set(stationId, seen);
    if (msg.eventId && seen.has(msg.eventId)) {
      result = seen.get(msg.eventId)!;
      duplicate = true;
    } else {
      result = e.handleStation(msg, stationId, now);
      if (msg.eventId) {
        seen.set(msg.eventId, result);
        if (seen.size > DEDUPE_SIZE) seen.delete(seen.keys().next().value!);
      }
    }
    if (msg.type === 'hello') replies.push(...this.stationBaseline(stationId));

    // Route engine output now so this station's own replies are returned in order.
    for (const o of e.drainStationOut()) {
      if (o.stationId === stationId || o.stationId === '*') replies.push(o.msg);
      if (o.stationId !== stationId) this.toStation(o.stationId, o.msg, stationId);
    }
    if (msg.eventId) replies.push({ type: 'ack', eventId: msg.eventId, ok: result.ok, error: result.ok ? undefined : result.error, duplicate: duplicate || undefined });
    if (via === 'http') {
      const pending = this.httpPending.get(stationId) ?? [];
      this.httpPending.delete(stationId);
      replies.unshift(...pending);
      replies.push({ type: 'locked', locked: e.stationLocked(stationId, now) });
      this.flush();
    }
    return { ok: result.ok, error: result.ok ? undefined : result.error, replies };
  }

  /** Connected sockets for a station id (tests and diagnostics). */
  clientsFor(stationId: string): Client[] {
    return [...this.clients].filter((c) => c.kind === 'station' && c.stationId === stationId);
  }

  private stationClient(id: string): Client | undefined {
    for (const c of this.clients) if (c.kind === 'station' && c.stationId === id) return c;
    return undefined;
  }

  private toStation(target: string | '*', msg: ServerToStation, except?: string) {
    const ids = target === '*' ? Object.keys(STATION_BY_ID) : [target];
    for (const id of ids) {
      if (id === except) continue;
      const c = this.stationClient(id);
      if (c) this.sendRaw(c.sock, msg);
      else if (this.engine.s.stations[id]?.via === 'http') {
        const q = this.httpPending.get(id) ?? [];
        q.push(msg);
        if (q.length > 20) q.shift();
        this.httpPending.set(id, q);
      }
    }
  }

  private stationBaseline(id: string): ServerToStation[] {
    const e = this.engine;
    const now = this.now();
    const def = STATION_BY_ID[id];
    const sab = e.s.sabotage;
    const locked = e.stationLocked(id, now);
    this.lastLocked.set(id, locked);
    const out: ServerToStation[] = [{ type: 'locked', locked }];
    if (!receivesSabotageAlerts(def)) {
      // Role booth, vote box, sabotage panels: nothing that depends on sabotage state.
      const pattern = locked ? 'locked' : 'idle';
      out.push({ type: 'ledState', pattern, color: LED_COLORS[pattern] });
      return out;
    }
    if (sab) {
      const m: ServerToStation = { type: 'sabotageActive', kind: sab.kind, deadlineMs: sab.deadline ? Math.max(0, sab.deadline - now) : 0 };
      if (sab.kind === 'oxygen' && def.sabotage === 'oxygen' && sab.code) m.code = sab.code;
      out.push(m);
    } else out.push({ type: 'sabotageActive', kind: 'none', deadlineMs: 0 });
    const pattern = def.kind === 'sabotage' ? (sab?.kind === def.sabotage ? 'alarm' : 'idle') : locked ? 'locked' : 'idle';
    out.push({ type: 'ledState', pattern, color: LED_COLORS[pattern] });
    return out;
  }

  private sendStationBaseline(c: Client) {
    for (const m of this.stationBaseline(c.stationId!)) this.sendRaw(c.sock, m);
  }

  // ---------- clock + broadcast ----------

  tick() {
    this.engine.tick(this.now());
    this.flush();
  }

  /** Drain engine outputs, push lock changes to stations, and send view patches. */
  flush() {
    const now = this.now();
    const e = this.engine;
    for (const o of e.drainStationOut()) this.toStation(o.stationId, o.msg);
    const logs = e.drainLog();
    if (logs.length) {
      for (const l of logs) this.persist.enqueue(l);
      this.logRing.push(...logs);
      if (this.logRing.length > LOG_RING) this.logRing.splice(0, this.logRing.length - LOG_RING);
      for (const c of this.clients) if (c.kind === 'admin') this.sendRaw(c.sock, { t: 'log', entries: logs });
    }
    for (const id of Object.keys(STATION_BY_ID)) {
      const locked = e.stationLocked(id, now);
      if (this.lastLocked.get(id) === locked) continue;
      this.lastLocked.set(id, locked);
      const c = this.stationClient(id);
      if (!c) continue;
      this.sendRaw(c.sock, { type: 'locked', locked });
      if (STATION_BY_ID[id].kind !== 'sabotage') {
        const pattern = locked ? 'locked' : 'idle';
        this.sendRaw(c.sock, { type: 'ledState', pattern, color: LED_COLORS[pattern] });
      }
    }

    const byChannel = new Map<string, Client[]>();
    for (const c of this.clients) {
      if (c.kind === 'station') continue;
      const list = byChannel.get(c.channel) ?? [];
      list.push(c);
      byChannel.set(c.channel, list);
    }
    for (const ch of this.channels.keys()) if (!byChannel.has(ch)) this.channels.delete(ch);
    for (const [ch, list] of byChannel) {
      const view = this.project(ch, now);
      if (view === null) {
        for (const c of list) {
          this.sendRaw(c.sock, { t: 'bye', reason: 'removed' });
          c.sock.close(4003, 'removed');
          this.clients.delete(c);
        }
        continue;
      }
      let st = this.channels.get(ch);
      if (!st) {
        st = { view, seq: 0 };
        this.channels.set(ch, st);
      } else {
        const ops = diff(st.view, view);
        if (ops.length) {
          st.seq++;
          st.view = view;
          const msg = JSON.stringify({ t: 'patch', seq: st.seq, ops } satisfies ServerMessage);
          for (const c of list) if (c.synced && c.sock.readyState === OPEN) c.sock.send(msg);
        }
      }
      for (const c of list) {
        if (c.synced) continue;
        c.synced = true;
        this.sendRaw(c.sock, { t: 'snapshot', seq: st.seq, view: st.view, serverNow: now });
      }
    }
  }

  private project(channel: string, now: number): unknown | null {
    const e = this.engine;
    if (channel === 'tv') return toJson(projectTv(e, { now }));
    if (channel === 'admin')
      return toJson(projectAdmin(e, { now, joinUrl: this.joinUrl, persistence: this.persist.status(), clients: this.clientCounts() }));
    if (channel.startsWith('player:')) {
      // Phones switched off by the GM: drop any connected /play sockets.
      if (!e.s.settings.phoneClients) return null;
      const p = e.player(channel.slice(7));
      return p ? toJson(projectPlayer(e, p, { now })) : null;
    }
    return null;
  }

  clientCounts() {
    const c = { tv: 0, admin: 0, players: 0, stations: 0 };
    for (const cl of this.clients) {
      if (cl.kind === 'tv') c.tv++;
      else if (cl.kind === 'admin') c.admin++;
      else if (cl.kind === 'player') c.players++;
      else c.stations++;
    }
    return c;
  }

  private sendRaw(sock: Sock, msg: ServerMessage | ServerToStation) {
    if (sock.readyState === OPEN) sock.send(JSON.stringify(msg));
  }
}

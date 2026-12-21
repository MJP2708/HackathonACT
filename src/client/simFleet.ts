'use client';
// Simulated ESP32 stations. Each one opens its own /ws?role=station socket, exactly like
// real firmware would, so the simulator exercises the real protocol path.
import { STATIONS, type StationDef } from '@/shared/constants';
import type { LedPattern, ServerToStation, StationToServer } from '@/shared/protocol';
import { wsUrl } from './useGameSocket';

type Outgoing = StationToServer extends infer M ? (M extends { type: string } ? Omit<M, 'stationId' | 'eventId' | 'seq'> : never) : never;

export interface SimStationState {
  connected: boolean;
  enabled: boolean;
  viaHttp: boolean;
  led: { pattern: LedPattern; color: string; reason?: string };
  locked: boolean;
  sabotage: { kind: string; deadlineMs: number; code?: string; at: number };
  /** Last small-screen message (role booth, vote box). */
  screen: { kind: string; text: string; role?: string; until: number } | null;
  rx: { at: number; text: string }[];
  lastError: string | null;
}

export class SimStation {
  readonly def: StationDef;
  st: SimStationState;
  private ws: WebSocket | null = null;
  private seq = 0;
  private boot = Math.random().toString(36).slice(2, 6);
  private hb: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private acks = new Map<string, (ok: boolean) => void>();
  constructor(
    def: StationDef,
    private notify: () => void,
  ) {
    this.def = def;
    this.st = {
      connected: false,
      enabled: false,
      viaHttp: false,
      led: { pattern: 'off', color: '#000000' },
      locked: true,
      sabotage: { kind: 'none', deadlineMs: 0, at: 0 },
      screen: null,
      rx: [],
      lastError: null,
    };
  }

  private set(patch: Partial<SimStationState>) {
    this.st = { ...this.st, ...patch };
    this.notify();
  }

  connect() {
    this.set({ enabled: true });
    if (this.st.viaHttp) {
      void this.send({ type: 'hello', room: this.def.room, fw: 'sim-1.0' });
      this.startHeartbeat();
      return;
    }
    if (this.ws) return;
    const ws = new WebSocket(wsUrl(`role=station&id=${this.def.id}`));
    this.ws = ws;
    ws.onopen = () => {
      this.set({ connected: true, lastError: null });
      void this.send({ type: 'hello', room: this.def.room, fw: 'sim-1.0' });
      this.startHeartbeat();
    };
    ws.onmessage = (ev) => this.receive(JSON.parse(ev.data as string) as ServerToStation);
    ws.onclose = (ev) => {
      this.ws = null;
      this.stopHeartbeat();
      this.set({ connected: false, lastError: ev.reason || null });
      // Firmware behaviour: reconnect with a fixed 2 s delay unless kicked/disabled.
      if (this.st.enabled && ev.code !== 4005 && ev.code !== 4000) this.retry = setTimeout(() => this.connect(), 2000);
      if (ev.code === 4005 || ev.code === 4000) this.set({ enabled: false });
    };
  }

  disconnect() {
    this.set({ enabled: false });
    if (this.retry) clearTimeout(this.retry);
    this.stopHeartbeat();
    this.ws?.close();
    this.ws = null;
    this.set({ connected: false });
  }

  setViaHttp(v: boolean) {
    const was = this.st.enabled;
    this.disconnect();
    this.set({ viaHttp: v });
    if (was) this.connect();
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    this.hb = setInterval(() => void this.send({ type: 'heartbeat', uptimeMs: Math.round(performance.now()), rssi: -40 - Math.round(Math.random() * 30) }), 5000);
  }
  private stopHeartbeat() {
    if (this.hb) clearInterval(this.hb);
    this.hb = null;
  }

  private receive(m: ServerToStation) {
    const rx = [{ at: Date.now(), text: JSON.stringify(m) }, ...this.st.rx].slice(0, 6);
    switch (m.type) {
      case 'ledState':
        this.set({ rx, led: { pattern: m.pattern, color: m.color, reason: m.reason } });
        break;
      case 'locked':
        this.set({ rx, locked: m.locked });
        break;
      case 'sabotageActive':
        this.set({ rx, sabotage: { kind: m.kind, deadlineMs: m.deadlineMs, code: m.code, at: Date.now() } });
        break;
      case 'screen':
        this.set({ rx, screen: { kind: m.kind, text: m.text, role: m.role, until: Date.now() + m.ms } });
        break;
      case 'ack': {
        this.acks.get(m.eventId)?.(m.ok);
        this.acks.delete(m.eventId);
        this.set({ rx, lastError: m.ok ? null : (m.error ?? 'error') });
        break;
      }
    }
  }

  /** Send a message with eventId/seq. Resolves with the server's ack (false on timeout). */
  send(msg: Outgoing): Promise<boolean> {
    const seq = ++this.seq;
    const full = { ...msg, stationId: this.def.id, eventId: `${this.def.id}-${this.boot}-${seq}`, seq } as StationToServer;
    if (this.st.viaHttp) {
      if (!this.st.enabled) return Promise.resolve(false);
      return fetch('/api/station-event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(full) })
        .then((r) => r.json())
        .then((r: { ok: boolean; error?: string; replies: ServerToStation[] }) => {
          this.set({ connected: true });
          for (const m of r.replies) this.receive(m);
          return r.ok;
        })
        .catch(() => {
          this.set({ connected: false, lastError: 'http-failed' });
          return false;
        });
    }
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.resolve(false);
    if (msg.type === 'heartbeat') {
      ws.send(JSON.stringify({ ...full, eventId: undefined }));
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const id = full.eventId!;
      const timer = setTimeout(() => {
        this.acks.delete(id);
        resolve(false);
      }, 3000);
      this.acks.set(id, (ok) => {
        clearTimeout(timer);
        resolve(ok);
      });
      ws.send(JSON.stringify(full));
    });
  }
}

export class SimFleet {
  readonly stations: SimStation[];
  private listeners = new Set<() => void>();
  private version = 0;
  constructor() {
    this.stations = STATIONS.map((d) => new SimStation(d, () => this.emit()));
  }
  get(id: string): SimStation {
    return this.stations.find((s) => s.def.id === id)!;
  }
  connectAll() {
    for (const s of this.stations) s.connect();
  }
  disconnectAll() {
    for (const s of this.stations) s.disconnect();
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;
  private emit() {
    this.version++;
    for (const l of this.listeners) l();
  }
}

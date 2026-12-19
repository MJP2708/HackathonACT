'use client';
// Browser side of /ws: snapshot + patches, heartbeat with measured ping, auto-reconnect with
// backoff, server clock offset for countdowns, and request/response for actions.
import { useCallback, useEffect, useRef, useState } from 'react';
import { applyPatch } from '@/shared/patch';
import type { AdminAction, LogEntry, PlayerAction, ServerMessage } from '@/shared/views';

export type ConnStatus = 'connecting' | 'live' | 'offline' | 'rejected';

const FATAL = new Set([4001, 4003, 4004, 4005]);

export interface GameSocket<V> {
  view: V | null;
  status: ConnStatus;
  ping: number | null;
  rejected: string | null;
  logs: LogEntry[];
  serverNow: () => number;
  admin: (action: AdminAction) => Promise<{ ok: boolean; error?: string }>;
  player: (action: PlayerAction) => Promise<{ ok: boolean; error?: string }>;
}

export function wsUrl(query: string) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws?${query}`;
}

export function useGameSocket<V>(query: string | null): GameSocket<V> {
  const [view, setView] = useState<V | null>(null);
  const [status, setStatus] = useState<ConnStatus>('connecting');
  const [ping, setPing] = useState<number | null>(null);
  const [rejected, setRejected] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const wsRef = useRef<WebSocket | null>(null);
  const offset = useRef(0);
  const viewRef = useRef<V | null>(null);
  const seqRef = useRef(-1);
  const reqId = useRef(1);
  const pending = useRef(new Map<number, (r: { ok: boolean; error?: string }) => void>());

  useEffect(() => {
    if (!query) return;
    let stopped = false;
    let attempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    let lastPong = Date.now();

    const connect = () => {
      if (stopped) return;
      setStatus('connecting');
      const ws = new WebSocket(wsUrl(query));
      wsRef.current = ws;

      const sendPing = () => {
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.send(JSON.stringify({ t: 'ping', ts: performance.now() }));
        // Two missed heartbeats: assume the link is dead and reconnect.
        if (Date.now() - lastPong > 12_000) ws.close();
      };

      ws.onopen = () => {
        attempt = 0;
        lastPong = Date.now();
        sendPing();
        pingTimer = setInterval(sendPing, 5000);
      };
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data as string) as ServerMessage;
        switch (m.t) {
          case 'hello':
            offset.current = m.serverNow - Date.now();
            break;
          case 'snapshot':
            seqRef.current = m.seq;
            viewRef.current = m.view as V;
            setView(viewRef.current);
            setStatus('live');
            break;
          case 'patch':
            if (m.seq !== seqRef.current + 1) {
              ws.send(JSON.stringify({ t: 'resync' }));
              break;
            }
            seqRef.current = m.seq;
            viewRef.current = applyPatch(viewRef.current, m.ops);
            setView(viewRef.current);
            break;
          case 'pong': {
            lastPong = Date.now();
            const rtt = performance.now() - m.ts;
            setPing(Math.round(rtt));
            offset.current = m.serverNow + rtt / 2 - Date.now();
            break;
          }
          case 'result': {
            const cb = m.id !== undefined ? pending.current.get(m.id) : undefined;
            if (cb) {
              pending.current.delete(m.id!);
              cb({ ok: m.ok, error: m.error });
            }
            break;
          }
          case 'log':
            setLogs((prev) => (m.reset ? m.entries : [...prev, ...m.entries]).slice(-300));
            break;
          case 'bye':
            setRejected(m.reason);
            break;
        }
      };
      ws.onclose = (ev) => {
        clearInterval(pingTimer);
        for (const cb of pending.current.values()) cb({ ok: false, error: 'disconnected' });
        pending.current.clear();
        if (stopped) return;
        if (FATAL.has(ev.code)) {
          setStatus('rejected');
          setRejected(ev.reason || 'rejected');
          return;
        }
        setStatus('offline');
        // Exponential backoff with jitter: 0.5s, 1s, 2s ... capped at 8s.
        const delay = Math.min(8000, 500 * 2 ** attempt) * (0.75 + Math.random() * 0.5);
        attempt++;
        retryTimer = setTimeout(connect, delay);
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      clearInterval(pingTimer);
      wsRef.current?.close();
    };
  }, [query]);

  const request = useCallback((t: 'admin' | 'player', action: AdminAction | PlayerAction) => {
    return new Promise<{ ok: boolean; error?: string }>((resolve) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return resolve({ ok: false, error: 'offline' });
      const id = reqId.current++;
      pending.current.set(id, resolve);
      ws.send(JSON.stringify({ t, id, action }));
    });
  }, []);

  const admin = useCallback((a: AdminAction) => request('admin', a), [request]);
  const player = useCallback((a: PlayerAction) => request('player', a), [request]);
  const serverNow = useCallback(() => Date.now() + offset.current, []);

  return { view, status, ping, rejected, logs, serverNow, admin, player };
}

/** Re-render on an interval (for countdowns). */
export function useTicker(ms = 250) {
  const [, setN] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setN((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

/** Remembers the previous value of something across renders. */
export function usePrevious<T>(v: T): T | undefined {
  const ref = useRef<T | undefined>(undefined);
  const prev = ref.current;
  useEffect(() => {
    ref.current = v;
  }, [v]);
  return prev;
}

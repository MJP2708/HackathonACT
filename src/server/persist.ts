// Batched, async, never-blocking persistence to Neon. If Neon is unreachable the game keeps
// running; writes stay queued in memory and are retried with backoff.
import { randomUUID } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { sql as dsql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/neon-http';
import type { LogEntry, PersistenceStatus } from '../shared/views';
import { DDL, events, games, players, votes } from './db/schema';
import type { Persister } from './hub';

const FLUSH_MS = 1000;
const MAX_QUEUE = 20_000;
const BATCH = 500;
const TIMEOUT_MS = 10_000;

/** The subset of a database the persister needs, so tests can inject a fake. */
export interface PersistBackend {
  ensureSchema(): Promise<void>;
  writeBatch(bootId: string, entries: LogEntry[]): Promise<void>;
}

function withTimeout<T>(p: Promise<T>, ms = TIMEOUT_MS): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`timeout after ${ms}ms`)), ms))]);
}

export function neonBackend(url: string): PersistBackend {
  const client = neon(url);
  const db = drizzle(client);
  return {
    async ensureSchema() {
      for (const stmt of DDL) await client.query(stmt);
    },
    async writeBatch(bootId, entries) {
      // Game-level rows first (idempotent upserts), then events in one insert.
      for (const e of entries) {
        const gameId = (e.data.gameId as string | null) ?? null;
        if (e.type === 'gameStarted' && gameId) {
          await db
            .insert(games)
            .values({ id: gameId, code: String(e.data.code), startedAt: new Date(e.at), settings: e.data.settings ?? {} })
            .onConflictDoNothing();
          const ps = (e.data.players as { id: string; name: string; color: number; uid: string | null; role: string | null }[]) ?? [];
          if (ps.length)
            await db
              .insert(players)
              .values(ps.map((p) => ({ gameId, playerId: p.id, name: p.name, color: p.color, uid: p.uid, role: p.role })))
              .onConflictDoNothing();
        } else if (e.type === 'gameOver' && gameId) {
          await db
            .update(games)
            .set({ endedAt: new Date(e.at), winner: String(e.data.winner), reason: String(e.data.reason) })
            .where(dsql`${games.id} = ${gameId}`);
          const ps = (e.data.players as { id: string; role: string | null; alive: boolean }[]) ?? [];
          for (const p of ps)
            await db
              .update(players)
              .set({ role: p.role, alive: p.alive })
              .where(dsql`${players.gameId} = ${gameId} AND ${players.playerId} = ${p.id}`);
        } else if (e.type === 'votesResolved' && gameId) {
          const v = Object.entries((e.data.votes as Record<string, string>) ?? {});
          if (v.length)
            await db
              .insert(votes)
              .values(v.map(([voterId, target]) => ({ gameId, meetingNo: Number(e.data.meetingNo), voterId, target, at: new Date(e.at) })))
              .onConflictDoNothing();
        }
      }
      await db
        .insert(events)
        .values(
          entries.map((e) => ({
            bootId,
            seq: e.seq,
            gameId: (e.data.gameId as string | null) ?? null,
            type: e.type,
            at: new Date(e.at),
            text: e.text,
            data: e.data,
          })),
        )
        .onConflictDoNothing();
    },
  };
}

export class BatchPersister implements Persister {
  private queue: LogEntry[] = [];
  private st: PersistenceStatus;
  private backoff = FLUSH_MS;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushing = false;
  private schemaReady = false;
  readonly bootId = randomUUID();

  constructor(private backend: PersistBackend | null) {
    this.st = { enabled: !!backend, queued: 0, dropped: 0, lastError: null, lastFlushAt: null, written: 0 };
    if (backend) this.schedule(0);
  }

  enqueue(entry: LogEntry) {
    if (!this.backend) return;
    this.queue.push(entry);
    if (this.queue.length > MAX_QUEUE) {
      const drop = this.queue.length - MAX_QUEUE;
      this.queue.splice(0, drop);
      this.st.dropped += drop;
    }
    this.st.queued = this.queue.length;
  }

  status(): PersistenceStatus {
    return { ...this.st, queued: this.queue.length };
  }

  private schedule(ms: number) {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, ms);
    this.timer.unref?.();
  }

  /** Flush once. Never throws. Exposed for tests and graceful shutdown. */
  async flush(): Promise<void> {
    if (!this.backend || this.flushing) return;
    this.flushing = true;
    let ok = true;
    try {
      if (!this.schemaReady) {
        await withTimeout(this.backend.ensureSchema());
        this.schemaReady = true;
      }
      while (this.queue.length) {
        const batch = this.queue.slice(0, BATCH);
        await withTimeout(this.backend.writeBatch(this.bootId, batch));
        this.queue.splice(0, batch.length);
        this.st.written += batch.length;
      }
      this.st.lastFlushAt = Date.now();
      this.st.lastError = null;
      this.backoff = FLUSH_MS;
    } catch (err) {
      ok = false;
      const msg = err instanceof Error ? err.message : String(err);
      if (this.st.lastError !== msg) console.warn(`[persist] Neon write failed, keeping ${this.queue.length} queued: ${msg}`);
      this.st.lastError = msg;
      this.backoff = Math.min(this.backoff * 2, 30_000);
    } finally {
      this.flushing = false;
      this.schedule(ok ? FLUSH_MS : this.backoff);
    }
  }
}

export function createPersister(url: string | undefined): BatchPersister {
  if (!url) {
    console.log('[persist] DATABASE_URL not set: running memory-only (no persistence).');
    return new BatchPersister(null);
  }
  return new BatchPersister(neonBackend(url));
}

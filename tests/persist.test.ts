import { describe, expect, it } from 'vitest';
import { BatchPersister, type PersistBackend } from '../src/server/persist';
import { GameEngine } from '../src/server/engine';
import { Hub } from '../src/server/hub';
import type { LogEntry } from '../src/shared/views';
import { T0, seeded } from './helpers';

class FakeBackend implements PersistBackend {
  down = true;
  rows: LogEntry[] = [];
  calls = 0;
  async ensureSchema() {
    if (this.down) throw new Error('getaddrinfo ENOTFOUND neon');
  }
  async writeBatch(_boot: string, entries: LogEntry[]) {
    this.calls++;
    if (this.down) throw new Error('fetch failed');
    // Mimic ON CONFLICT DO NOTHING on (boot, seq).
    for (const e of entries) if (!this.rows.some((r) => r.seq === e.seq)) this.rows.push(e);
  }
}

describe('persistence', () => {
  it('keeps the game running and queues while Neon is down, then drains in order', async () => {
    const backend = new FakeBackend();
    const persist = new BatchPersister(backend);
    const engine = new GameEngine({ rng: seeded(), now: T0 });
    const hub = new Hub({ engine, adminPin: '1', publicBase: 'http://x', persist, now: () => T0 });
    for (let i = 0; i < 5; i++) hub.adminAction({ a: 'addPlayer', name: `N${i}` });
    hub.adminAction({ a: 'start' });
    hub.tick();
    expect(engine.s.phase).toBe('roleReveal'); // game unaffected

    await persist.flush(); // fails, must not throw
    const st = persist.status();
    expect(st.lastError).toMatch(/ENOTFOUND/);
    expect(st.queued).toBe(6);
    expect(backend.rows).toHaveLength(0);

    backend.down = false;
    await persist.flush();
    expect(persist.status()).toMatchObject({ queued: 0, lastError: null, written: 6 });
    expect(backend.rows.map((r) => r.type)).toEqual(['playerJoined', 'playerJoined', 'playerJoined', 'playerJoined', 'playerJoined', 'gameStarted']);
    expect(backend.rows.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('a batch that fails mid-way is retried without duplicating rows', async () => {
    const backend = new FakeBackend();
    backend.down = false;
    const persist = new BatchPersister(backend);
    const entry = (seq: number): LogEntry => ({ seq, at: T0, type: 'x', text: 'x', data: {} });
    persist.enqueue(entry(1));
    persist.enqueue(entry(2));
    // Simulate: write lands, then the response is lost.
    const orig = backend.writeBatch.bind(backend);
    let first = true;
    backend.writeBatch = async (b, e) => {
      await orig(b, e);
      if (first) {
        first = false;
        throw new Error('timeout after 10000ms');
      }
    };
    await persist.flush();
    expect(persist.status().queued).toBe(2);
    await persist.flush();
    expect(persist.status().queued).toBe(0);
    expect(backend.rows).toHaveLength(2);
  });

  it('memory-only mode (no DATABASE_URL) is a no-op', () => {
    const p = new BatchPersister(null);
    p.enqueue({ seq: 1, at: T0, type: 'x', text: 'x', data: {} });
    expect(p.status()).toMatchObject({ enabled: false, queued: 0 });
  });
});

// SECURITY: the /tv channel must never receive roles, task assignments, UIDs/tokens,
// live votes, or who triggered a sabotage. Drive a full game through the real Hub and
// inspect every byte sent to a TV socket.
import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/server/engine';
import { Hub, type Sock } from '../src/server/hub';
import { applyPatch } from '../src/shared/patch';
import { TASKS } from '../src/shared/constants';
import type { ServerMessage, TvView } from '../src/shared/views';
import { T0, seeded } from './helpers';

class FakeSock implements Sock {
  readyState = 1;
  sent: string[] = [];
  send(d: string) {
    this.sent.push(d);
  }
  close() {
    this.readyState = 3;
  }
  msgs(): ServerMessage[] {
    return this.sent.map((s) => JSON.parse(s));
  }
}

const FORBIDDEN_KEYS = ['role', 'roles', 'tasks', 'uid', 'token', 'triggeredBy', 'liveVotes', 'fellowImpostors', 'sabotageControl', 'votedFor'];

function keysDeep(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => keysDeep(x, out));
  else if (v && typeof v === 'object')
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      keysDeep(x, out);
    }
  return out;
}

function setup(settings: { confirmEjects?: boolean; anonymousVotes?: boolean } = {}) {
  const clock = { now: T0 };
  const engine = new GameEngine({ rng: seeded(3), now: T0 });
  const hub = new Hub({ engine, adminPin: '9999', publicBase: 'http://test:3000', now: () => clock.now });
  for (let i = 0; i < 8; i++) engine.addPlayer(`P${i + 1}`, `CAFE${i}`, T0);
  engine.updateSettings({ confirmEjects: false, anonymousVotes: false, ...settings }, T0);
  const tv = new FakeSock();
  hub.connect(tv, new URLSearchParams('role=tv'));
  const players = new Map<string, FakeSock>();
  for (const p of engine.s.players) {
    const s = new FakeSock();
    hub.connect(s, new URLSearchParams(`role=player&token=${p.token}`));
    players.set(p.id, s);
  }
  return { clock, engine, hub, tv, players };
}

/** Plays a whole game: tasks, sabotage, a death, a body report, votes, ejection, game over. */
function playFullGame(ctx: ReturnType<typeof setup>, onStep: (label: string) => void) {
  const { clock, engine: e, hub } = ctx;
  const step = (label: string, ms = 0) => {
    clock.now += ms;
    hub.tick();
    onStep(label);
  };
  hub.adminAction({ a: 'start' });
  step('roleReveal');
  step('playing', e.s.settings.roleRevealSec * 1000);
  const imp = e.s.players.find((p) => p.role === 'impostor')!;
  const crew = e.s.players.filter((p) => p.role === 'crew');
  // Tasks over the station protocol.
  for (const p of crew.slice(0, 3)) {
    const t = p.tasks[0];
    hub.stationEvent(TASKS[t.id].stationId, { type: 'taskComplete', stationId: TASKS[t.id].stationId, playerId: p.uid, taskId: t.id }, 'ws');
    step('task');
  }
  // Impostor sabotages from their phone after the cooldown.
  clock.now = e.s.sabotageReadyAt;
  expect(hub.playerAction(imp.id, { a: 'sabotage', kind: 'reactor' }).ok).toBe(true);
  step('sabotage');
  hub.stationEvent('reactor-hand-a', { type: 'sabotageFixed', stationId: 'reactor-hand-a', kind: 'reactor' }, 'ws');
  step('hand-a');
  hub.stationEvent('reactor-hand-b', { type: 'sabotageFixed', stationId: 'reactor-hand-b', kind: 'reactor' }, 'ws');
  step('fixed');
  clock.now = e.s.sabotageReadyAt;
  hub.playerAction(imp.id, { a: 'sabotage', kind: 'comms' });
  step('comms');
  // A death, reported by the victim's phone, then reported at the cafeteria.
  expect(hub.playerAction(crew[0].id, { a: 'iDied' }).ok).toBe(true);
  step('death');
  hub.stationEvent('cafeteria-button', { type: 'reportBody', stationId: 'cafeteria-button', playerId: crew[1].uid }, 'ws');
  step('meeting');
  clock.now = e.s.meeting!.discussionEndsAt;
  step('voting');
  for (const p of e.s.players.filter((p) => p.alive)) {
    hub.playerAction(p.id, { a: 'vote', target: p.id === imp.id ? crew[2].id : imp.id });
    step('vote');
  }
  clock.now = e.s.meeting!.resolved!.revealEndsAt;
  step('ejection');
  clock.now = e.s.ejection!.endsAt;
  step('end');
  expect(e.s.phase).toBe('gameOver');
  return { imp, crew };
}

describe('TV projection leak test', () => {
  it('never sends roles, tasks, UIDs, live votes or sabotage trigger to /tv before game over', () => {
    const ctx = setup({ confirmEjects: false });
    let view: TvView | null = null;
    let cursor = 0;
    const phasesSeen = new Set<string>();
    const { imp } = playFullGame(ctx, () => {
      const msgs = ctx.tv.sent.slice(cursor);
      cursor = ctx.tv.sent.length;
      for (const raw of msgs) {
        const m = JSON.parse(raw) as ServerMessage;
        if (m.t === 'snapshot') view = m.view as TvView;
        if (m.t === 'patch') view = applyPatch(view, m.ops);
        if (view && view.phase !== 'gameOver') {
          phasesSeen.add(view.phase);
          // Inspect both the wire message and the reconstructed view.
          const keys = new Set([...keysDeep(m), ...keysDeep(view)]);
          for (const k of FORBIDDEN_KEYS) expect(keys.has(k), `TV got key "${k}" in phase ${view.phase}: ${raw}`).toBe(false);
          expect(raw).not.toMatch(/impostor"\s*:\s*true|"crew"|"impostor"(?!s)/i);
          for (const p of ctx.engine.s.players) {
            expect(raw).not.toContain(p.token);
            if (p.uid) expect(raw).not.toContain(p.uid);
          }
          // The impostor's id may appear (players list, votes at reveal), but never next to a sabotage.
          if (view.sabotage) {
            for (const p of ctx.engine.s.players) expect(JSON.stringify(view.sabotage)).not.toContain(`"${p.id}"`);
            expect(Object.keys(view.sabotage)).not.toContain('code');
          }
          // confirm-ejects is off: alignment of the ejected player is never sent.
          expect(raw).not.toMatch(/"wasImpostor":(true|false)/);
          // Who-voted-for-whom stays hidden until the reveal.
          if (view.meeting && !view.meeting.reveal) expect(raw).not.toMatch(/"target"/);
        }
      }
    });
    expect([...phasesSeen].sort()).toEqual(['ejection', 'lobby', 'meeting', 'playing', 'roleReveal', 'voting']);
    // The game-over screen is the one place roles appear.
    const final = view as unknown as TvView;
    expect(final.phase).toBe('gameOver');
    expect(final.result!.roles[imp.id]).toBe('impostor');
  });

  it('hides the progress bar data during comms sabotage', () => {
    const ctx = setup();
    ctx.hub.adminAction({ a: 'start' });
    ctx.clock.now += 60_000;
    ctx.hub.tick();
    ctx.hub.adminAction({ a: 'sabotage', kind: 'comms' });
    ctx.hub.tick();
    const m = ctx.tv.msgs().filter((x) => x.t === 'patch').at(-1)!;
    expect(JSON.stringify(m)).toMatch(/"progress"\],"v":null|"p":\["progress"\],"v":null/);
  });

  it('with confirm-ejects on, only the ejected player\'s alignment is revealed', () => {
    const ctx = setup({ confirmEjects: true });
    let wasImpostorSeen = 0;
    playFullGame(ctx, () => {});
    for (const raw of ctx.tv.sent) {
      const m = JSON.parse(raw) as ServerMessage;
      const keys = keysDeep(m);
      if (/"wasImpostor":(true|false)/.test(raw)) wasImpostorSeen++;
      if (m.t === 'patch' || m.t === 'snapshot') {
        const view = m.t === 'snapshot' ? (m.view as TvView) : null;
        if (view && view.phase !== 'gameOver') expect(keys.has('role')).toBe(false);
      }
    }
    expect(wasImpostorSeen).toBeGreaterThan(0);
  });

  it('roles only go to the owning player socket', () => {
    const ctx = setup();
    ctx.hub.adminAction({ a: 'start' });
    ctx.hub.tick();
    for (const p of ctx.engine.s.players) {
      const sock = ctx.players.get(p.id)!;
      let view: { me: { role: string; id: string }; fellowImpostors: string[] } | null = null;
      for (const m of sock.msgs()) {
        if (m.t === 'snapshot') view = m.view as never;
        if (m.t === 'patch') view = applyPatch(view, m.ops);
      }
      expect(view!.me.id).toBe(p.id);
      expect(view!.me.role).toBe(p.role);
      // A crewmate's stream never contains the word "impostor" as a value (game not over).
      const all = sock.sent.join('\n');
      if (p.role === 'crew') expect(all).not.toMatch(/"impostor"/);
      else expect(view!.fellowImpostors).toEqual([]);
    }
  });
});

describe('hub protocol behaviour', () => {
  it('station events are idempotent by eventId', () => {
    const ctx = setup();
    ctx.hub.adminAction({ a: 'start' });
    ctx.clock.now += 60_000;
    ctx.hub.tick();
    const p = ctx.engine.s.players.find((x) => x.role === 'crew')!;
    const t = p.tasks[0];
    const st = TASKS[t.id].stationId;
    const msg = { type: 'taskComplete', stationId: st, playerId: p.uid, taskId: t.id, eventId: 'evt-1', seq: 1 };
    const a = ctx.hub.stationEvent(st, msg, 'ws');
    const b = ctx.hub.stationEvent(st, msg, 'ws');
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect(b.replies.find((r) => r.type === 'ack')).toMatchObject({ eventId: 'evt-1', ok: true, duplicate: true });
    expect(ctx.engine.taskTotals().done).toBe(1);
  });

  it('rejects bad PINs, unknown stations and invalid messages', () => {
    const ctx = setup();
    const s = new FakeSock();
    expect(ctx.hub.connect(s, new URLSearchParams('role=admin&pin=0000'))).toBeNull();
    expect(ctx.hub.connect(new FakeSock(), new URLSearchParams('role=station&id=nope'))).toBeNull();
    expect(ctx.hub.stationEvent('medbay-scan', { type: 'taskComplete', pct: 5 }, 'ws')).toMatchObject({ ok: false, error: 'invalid-message' });
  });

  it('sends small patches after the first snapshot', () => {
    const ctx = setup();
    const before = ctx.tv.sent.length;
    ctx.hub.adminAction({ a: 'start' });
    ctx.hub.tick();
    const patches = ctx.tv.sent.slice(before);
    expect(patches.length).toBeGreaterThan(0);
    for (const p of patches) expect(JSON.parse(p).t).toBe('patch');
    expect(Math.max(...patches.map((p) => p.length))).toBeLessThan(1500);
  });
});

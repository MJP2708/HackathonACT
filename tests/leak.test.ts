// SECURITY: the /tv channel must never receive roles, task assignments, UIDs/tokens,
// live votes, or who triggered a sabotage. Drive a full game through the real Hub and
// inspect every byte sent to a TV socket.
import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/server/engine';
import { Hub, type Sock } from '../src/server/hub';
import { applyPatch } from '../src/shared/patch';
import { STATIONS, TASKS } from '../src/shared/constants';
import type { ServerToStation } from '../src/shared/protocol';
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

function setup(settings: { confirmEjects?: boolean; anonymousVotes?: boolean; phoneClients?: boolean } = {}) {
  const clock = { now: T0 };
  const engine = new GameEngine({ rng: seeded(3), now: T0 });
  const hub = new Hub({ engine, adminPin: '9999', publicBase: 'http://test:3000', now: () => clock.now });
  for (let i = 0; i < 8; i++) engine.addPlayer(`P${i + 1}`, `CAFE${i}`, T0);
  engine.updateSettings({ confirmEjects: false, anonymousVotes: false, ...settings }, T0);
  const tv = new FakeSock();
  hub.connect(tv, new URLSearchParams('role=tv'));
  const players = new Map<string, FakeSock>();
  if (settings.phoneClients)
    for (const p of engine.s.players) {
      const s = new FakeSock();
      hub.connect(s, new URLSearchParams(`role=player&token=${p.token}`));
      players.set(p.id, s);
    }
  // Every station is online, so we can inspect what each one receives.
  const stations = new Map<string, FakeSock>();
  for (const d of STATIONS) {
    const s = new FakeSock();
    hub.connect(s, new URLSearchParams(`role=station&id=${d.id}`));
    stations.set(d.id, s);
  }
  return { clock, engine, hub, tv, players, stations };
}

type Ctx = ReturnType<typeof setup>;

/** Send a station message over that station's socket, the way firmware does. */
function station(ctx: Ctx, id: string, msg: Record<string, unknown>) {
  ctx.hub.message(ctx.hub.clientsFor(id)[0], JSON.stringify({ stationId: id, ...msg }));
}

/** Plays a whole game with passes and stations only: booth, tasks, panel sabotage, kill, report, vote box, ejection. */
function playFullGame(ctx: Ctx, onStep: (label: string) => void) {
  const { clock, engine: e, hub } = ctx;
  const step = (label: string, ms = 0) => {
    clock.now += ms;
    hub.tick();
    onStep(label);
  };
  hub.adminAction({ a: 'start' });
  step('roleReveal');
  for (const p of e.s.players) {
    station(ctx, 'role-booth', { type: 'tap', uid: p.uid });
    step('booth', 500);
  }
  // Everyone checked in: play starts 5 s after the last tap.
  step('playing', 5000);
  expect(e.s.phase).toBe('playing');
  const imp = e.s.players.find((p) => p.role === 'impostor')!;
  const crew = e.s.players.filter((p) => p.role === 'crew');
  for (const p of crew.slice(0, 3)) {
    const t = p.tasks[0];
    station(ctx, TASKS[t.id].stationId, { type: 'taskComplete', playerId: p.uid, taskId: t.id });
    step('task');
  }
  // A crewmate tries a sabotage panel: silently ignored.
  station(ctx, 'electrical-sabotage', { type: 'tap', uid: crew[0].uid });
  station(ctx, 'electrical-sabotage', { type: 'press', kind: 'lights' });
  step('crew-press');
  expect(e.s.sabotage).toBeNull();
  // The Impostor sabotages the reactor from the Reactor panel after the cooldown.
  clock.now = e.s.sabotageReadyAt;
  station(ctx, 'reactor-sabotage', { type: 'tap', uid: imp.uid });
  station(ctx, 'reactor-sabotage', { type: 'press', kind: 'reactor' });
  step('sabotage');
  expect(e.s.sabotage?.kind).toBe('reactor');
  station(ctx, 'reactor-hand-a', { type: 'sabotageFixed', kind: 'reactor' });
  step('hand-a');
  station(ctx, 'reactor-hand-b', { type: 'sabotageFixed', kind: 'reactor' });
  step('fixed');
  clock.now = e.s.sabotageReadyAt;
  station(ctx, 'comms-sabotage', { type: 'tap', uid: imp.uid });
  station(ctx, 'comms-sabotage', { type: 'press', kind: 'comms' });
  step('comms');
  expect(e.s.sabotage?.kind).toBe('comms');
  // The GM records a kill, then someone reports the body at the cafeteria.
  expect(hub.adminAction({ a: 'markDead', id: crew[0].id, killerId: imp.id }).ok).toBe(true);
  step('death');
  station(ctx, 'cafeteria-button', { type: 'reportBody', playerId: crew[1].uid });
  step('meeting');
  clock.now = e.s.meeting!.discussionEndsAt;
  step('voting');
  for (const p of e.s.players.filter((p) => p.alive)) {
    const target = p.id === imp.id ? crew[2] : imp;
    station(ctx, 'vote-box', { type: 'tap', uid: p.uid });
    station(ctx, 'vote-box', { type: 'vote', target: target.color });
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
          // Nothing from the role booth screen ever reaches the TV.
          expect(raw).not.toMatch(/CREWMATE|: IMPOSTOR|Fake tasks|Partner:|"screen"/);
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
    ctx.hub.adminAction({ a: 'advance' });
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

  it('roles only go to the owning player socket (dev phone fallback)', () => {
    const ctx = setup({ phoneClients: true });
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
    ctx.hub.adminAction({ a: 'advance' });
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

describe('stations without phones', () => {
  it('role booth screens go only to the role booth, and show the right role', () => {
    const ctx = setup();
    playFullGame(ctx, () => {});
    const roleScreens = new Map<string, ServerToStation[]>();
    for (const [id, sock] of ctx.stations) {
      const screens = (sock.msgs() as unknown as ServerToStation[]).filter((m) => m.type === 'screen' && m.kind === 'role');
      if (screens.length) roleScreens.set(id, screens);
    }
    expect([...roleScreens.keys()]).toEqual(['role-booth']);
    const screens = roleScreens.get('role-booth')! as Extract<ServerToStation, { type: 'screen' }>[];
    expect(screens).toHaveLength(8);
    for (const [i, p] of ctx.engine.s.players.entries()) {
      expect(screens[i].role).toBe(p.role);
      expect(screens[i].text).toContain(p.name.toUpperCase());
    }
    // No other station ever hears about roles.
    for (const [id, sock] of ctx.stations) if (id !== 'role-booth') expect(sock.sent.join('\n')).not.toMatch(/CREWMATE|IMPOSTOR|"role"/);
  });

  it('sabotage panels give byte-identical replies for valid and invalid taps and presses', () => {
    const ctx = setup();
    const { engine: e, hub, clock } = ctx;
    hub.adminAction({ a: 'start' });
    hub.adminAction({ a: 'advance' });
    hub.tick();
    const imp = e.s.players.find((p) => p.role === 'impostor')!;
    const crew = e.s.players.filter((p) => p.role === 'crew');
    const panel = 'admin-sabotage';
    const sock = ctx.stations.get(panel)!;
    let n = 0;
    const norm = (list: string[]) => list.map((m) => m.replace(/"eventId":"e\d+"/, '"eventId":"X"'));
    /** Tap (optional) + press; returns everything the panel received, with event ids normalised. */
    const attempt = (uid: string | null) => {
      const before = sock.sent.length;
      if (uid) station(ctx, panel, { type: 'tap', uid, eventId: `e${++n}` });
      station(ctx, panel, { type: 'press', kind: 'oxygen', eventId: `e${++n}` });
      hub.tick();
      return norm(sock.sent.slice(before));
    };
    const ignored = [
      attempt(crew[0].uid!), // crew
      attempt('NOT-A-PASS'), // unknown pass
      attempt(imp.uid!), // impostor, but still in cooldown
    ];
    expect(e.s.sabotage).toBeNull();
    clock.now = e.s.sabotageReadyAt;
    const noTap = attempt(null);
    // A press after the tap window expired.
    station(ctx, panel, { type: 'tap', uid: imp.uid, eventId: `e${++n}` });
    clock.now += e.s.settings.tapWindowSec * 1000 + 1;
    const lateBefore = sock.sent.length;
    station(ctx, panel, { type: 'press', kind: 'oxygen', eventId: `e${++n}` });
    hub.tick();
    const late = norm(sock.sent.slice(lateBefore));
    expect(e.s.sabotage).toBeNull();
    const valid = attempt(imp.uid!);
    expect(e.s.sabotage?.kind).toBe('oxygen');
    for (const r of ignored) expect(r).toEqual(valid);
    expect(noTap).toEqual(valid.slice(2));
    expect(late).toEqual(valid.slice(2));
    // Exactly: armed light + ack, pressed light + ack. No sabotage state, no error.
    expect(valid.map((m) => JSON.parse(m).type)).toEqual(['ledState', 'ack', 'ledState', 'ack']);
    expect(valid.join()).not.toMatch(/sabotageActive|"ok":false|error|oxygen/);
  });

  it('the vote box never echoes the choice, and the TV only sees "voted" until the reveal', () => {
    const ctx = setup();
    const { engine: e, hub } = ctx;
    hub.adminAction({ a: 'start' });
    hub.adminAction({ a: 'advance' });
    hub.adminAction({ a: 'forceMeeting' });
    hub.adminAction({ a: 'advance' });
    hub.tick();
    expect(e.s.phase).toBe('voting');
    const box = ctx.stations.get('vote-box')!;
    const tvBefore = ctx.tv.sent.length;
    const [a, b] = e.s.players;
    station(ctx, 'vote-box', { type: 'tap', uid: a.uid });
    station(ctx, 'vote-box', { type: 'vote', target: b.color });
    hub.tick();
    expect(e.s.meeting!.votes[a.id]).toBe(b.id);
    const boxText = box.sent.join('\n');
    expect(boxText).toContain('VOTE RECORDED');
    expect(boxText).not.toContain(b.name);
    const tvText = ctx.tv.sent.slice(tvBefore).join('\n');
    expect(tvText).toContain(`"${a.id}"`); // the "voted" marker
    expect(tvText).not.toMatch(/"target"|"votes"/);
  });

  it('phones are refused unless the GM enables the dev fallback', () => {
    const ctx = setup();
    const p = ctx.engine.s.players[0];
    expect(ctx.hub.connect(new FakeSock(), new URLSearchParams(`role=player&token=${p.token}`))).toBeNull();
    expect(ctx.hub.join(ctx.engine.s.code, 'Zed')).toMatchObject({ ok: false, error: 'phones-disabled' });
  });
});

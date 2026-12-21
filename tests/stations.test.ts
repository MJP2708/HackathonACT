// Role booth, sabotage panels and vote box: the phone-free player input path.
import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/server/engine';
import type { ServerToStation, StationToServer } from '../src/shared/protocol';
import { T0, crew, expectOk, impostors, playingGame, seeded, toVoting } from './helpers';

type Screen = Extract<ServerToStation, { type: 'screen' }>;
type Msg = StationToServer extends infer M ? (M extends unknown ? Omit<M, 'stationId'> : never) : never;

function send(e: GameEngine, stationId: string, msg: Msg, now: number) {
  return e.handleStation({ ...msg, stationId } as StationToServer, stationId, now);
}
function out(e: GameEngine, stationId: string) {
  return e.drainStationOut().filter((o) => o.stationId === stationId).map((o) => o.msg);
}
function lastScreen(msgs: ServerToStation[]): Screen | undefined {
  return msgs.filter((m): m is Screen => m.type === 'screen').at(-1);
}

describe('role booth', () => {
  it('shows the tapped player their own role and tasks, privately', () => {
    const e = new GameEngine({ rng: seeded(5), now: T0 });
    for (let i = 0; i < 6; i++) e.addPlayer(`P${i + 1}`, `UID${i + 1}`, T0);
    expectOk(e.startGame(T0));
    e.drainStationOut();
    for (const p of e.s.players) {
      expectOk(send(e, 'role-booth', { type: 'tap', uid: p.uid! }, T0 + 1000));
      const s = lastScreen(out(e, 'role-booth'))!;
      expect(s.kind).toBe('role');
      expect(s.role).toBe(p.role);
      expect(s.text).toContain(p.role === 'impostor' ? 'IMPOSTOR' : 'CREWMATE');
      expect(s.text).toContain(p.role === 'impostor' ? 'Fake tasks' : 'Tasks:');
      expect(s.text.split('\n')).toHaveLength(2 + p.tasks.length);
    }
  });

  it('starts play 5 s after everyone has checked their role', () => {
    const e = new GameEngine({ rng: seeded(5), now: T0 });
    for (let i = 0; i < 4; i++) e.addPlayer(`P${i + 1}`, `UID${i + 1}`, T0);
    expectOk(e.startGame(T0));
    expect(e.s.roleRevealEndsAt).toBe(T0 + e.s.settings.roleRevealSec * 1000);
    for (const p of e.s.players) send(e, 'role-booth', { type: 'tap', uid: p.uid! }, T0 + 2000);
    expect(e.s.roleRevealEndsAt).toBe(T0 + 7000);
    e.tick(T0 + 7000);
    expect(e.s.phase).toBe('playing');
  });

  it('handles unknown passes and the lobby', () => {
    const e = new GameEngine({ rng: seeded(5), now: T0 });
    e.addPlayer('Ava', 'AA11', T0);
    expect(send(e, 'role-booth', { type: 'tap', uid: 'ZZ99' }, T0).ok).toBe(false);
    expect(lastScreen(out(e, 'role-booth'))!.kind).toBe('error');
    expect(e.drainLog().some((l) => l.type === 'unknownPass' && l.text.includes('ZZ99'))).toBe(true);
    expectOk(send(e, 'role-booth', { type: 'tap', uid: 'aa:11' }, T0));
    expect(lastScreen(out(e, 'role-booth'))!.text).toContain('Pass registered');
  });
});

describe('sabotage panels', () => {
  function tapPress(e: GameEngine, uid: string, now: number, kind: 'lights' | 'reactor' = 'lights', station = 'electrical-sabotage') {
    expectOk(send(e, station, { type: 'tap', uid }, now));
    return send(e, station, { type: 'press', kind }, now + 500);
  }

  it('accepts a press only from an alive Impostor after the cooldown, within the tap window', () => {
    const { e, clock } = playingGame(8);
    const imp = impostors(e)[0];
    const mate = crew(e)[0];
    // Crew: ignored (but still "ok" to the station).
    expect(tapPress(e, mate.uid!, clock.now).ok).toBe(true);
    expect(e.s.sabotage).toBeNull();
    // Impostor during cooldown: ignored.
    tapPress(e, imp.uid!, clock.now);
    expect(e.s.sabotage).toBeNull();
    clock.now = e.s.sabotageReadyAt;
    // Press without a tap: ignored.
    send(e, 'electrical-sabotage', { type: 'press', kind: 'lights' }, clock.now);
    expect(e.s.sabotage).toBeNull();
    // Tap, then press too late: ignored.
    send(e, 'electrical-sabotage', { type: 'tap', uid: imp.uid! }, clock.now);
    send(e, 'electrical-sabotage', { type: 'press', kind: 'lights' }, clock.now + e.s.settings.tapWindowSec * 1000 + 1);
    expect(e.s.sabotage).toBeNull();
    // Another station's tap doesn't count either.
    send(e, 'comms-sabotage', { type: 'tap', uid: imp.uid! }, clock.now);
    send(e, 'electrical-sabotage', { type: 'press', kind: 'lights' }, clock.now + 100);
    expect(e.s.sabotage).toBeNull();
    // Valid: any panel can trigger any sabotage.
    tapPress(e, imp.uid!, clock.now, 'reactor');
    expect(e.s.sabotage).toMatchObject({ kind: 'reactor', triggeredBy: imp.id });
  });

  it('ignores a dead Impostor', () => {
    const e = new GameEngine({ rng: seeded(9), now: T0 });
    for (let i = 0; i < 8; i++) e.addPlayer(`P${i + 1}`, `UID${i + 1}`, T0);
    expectOk(e.updateSettings({ impostorCount: 2 }, T0));
    expectOk(e.startGame(T0));
    expectOk(e.advance(T0));
    const [a] = impostors(e);
    expectOk(e.markDead(a.id, T0, 'admin'));
    expect(e.s.phase).toBe('playing');
    tapPress(e, a.uid!, e.s.sabotageReadyAt);
    expect(e.s.sabotage).toBeNull();
  });

  it('logs every press for the GM, marked secret, and never sends sabotage alerts to panels', () => {
    const { e, clock } = playingGame(8);
    const imp = impostors(e)[0];
    e.drainLog();
    tapPress(e, crew(e)[1].uid!, clock.now);
    clock.now = e.s.sabotageReadyAt;
    e.drainStationOut();
    tapPress(e, imp.uid!, clock.now);
    const outs = e.drainStationOut();
    expect(outs.filter((o) => o.msg.type === 'sabotageActive').length).toBeGreaterThan(0);
    expect(outs.some((o) => o.msg.type === 'sabotageActive' && o.stationId.endsWith('-sabotage'))).toBe(false);
    expect(outs.some((o) => o.msg.type === 'sabotageActive' && (o.stationId === 'vote-box' || o.stationId === 'role-booth'))).toBe(false);
    const presses = e.drainLog().filter((l) => l.type === 'sabotagePress');
    expect(presses.map((l) => l.data.accepted)).toEqual([false, true]);
    expect(presses.every((l) => l.secret)).toBe(true);
    expect(presses[0].text).toContain('not the Impostor');
  });

  it('panels are locked only by phase, never by cooldown or an active sabotage', () => {
    const { e, clock } = playingGame(8);
    expect(e.stationLocked('admin-sabotage', clock.now)).toBe(false);
    expectOk(e.triggerSabotage('lights', 'admin', clock.now));
    expect(e.stationLocked('admin-sabotage', clock.now)).toBe(false);
    expectOk(e.forceMeeting(clock.now));
    expect(e.stationLocked('admin-sabotage', clock.now)).toBe(true);
  });
});

describe('vote box', () => {
  function meeting() {
    const g = playingGame(8);
    expectOk(g.e.forceMeeting(g.clock.now));
    toVoting(g.e, g.clock);
    g.e.drainStationOut();
    return g;
  }
  const vote = (e: GameEngine, uid: string, target: number | 'skip', now: number) => {
    send(e, 'vote-box', { type: 'tap', uid }, now);
    return send(e, 'vote-box', { type: 'vote', target }, now + 300);
  };

  it('records a vote by seat colour and shows only "voted"', () => {
    const { e, clock } = meeting();
    const [a, b] = e.s.players;
    expectOk(vote(e, a.uid!, b.color, clock.now));
    expect(e.s.meeting!.votes[a.id]).toBe(b.id);
    const s = lastScreen(out(e, 'vote-box'))!;
    expect(s.kind).toBe('voted');
    expect(s.text).not.toContain(b.name);
    expectOk(vote(e, b.uid!, 'skip', clock.now));
    expect(e.s.meeting!.votes[b.id]).toBe('skip');
  });

  it('needs a fresh tap, refuses ghosts and double votes', () => {
    const { e, clock } = meeting();
    const [a, b, c] = e.s.players;
    expect(send(e, 'vote-box', { type: 'vote', target: b.color }, clock.now)).toMatchObject({ ok: false, error: 'tap-first' });
    send(e, 'vote-box', { type: 'tap', uid: a.uid! }, clock.now);
    expect(send(e, 'vote-box', { type: 'vote', target: b.color }, clock.now + e.s.settings.tapWindowSec * 1000 + 1)).toMatchObject({
      ok: false,
      error: 'tap-first',
    });
    expectOk(vote(e, a.uid!, b.color, clock.now));
    // The tap is used up: a second press does nothing.
    expect(send(e, 'vote-box', { type: 'vote', target: c.color }, clock.now + 400)).toMatchObject({ ok: false, error: 'tap-first' });
    expect(send(e, 'vote-box', { type: 'tap', uid: a.uid! }, clock.now)).toMatchObject({ ok: false, error: 'already-voted' });
    expectOk(e.markDead(c.id, clock.now, 'admin'));
    expect(send(e, 'vote-box', { type: 'tap', uid: c.uid! }, clock.now)).toMatchObject({ ok: false, error: 'dead-cannot-vote' });
    expect(e.s.meeting!.votes[c.id]).toBeUndefined();
  });

  it('refuses empty seats and dead targets but keeps the tap for a retry', () => {
    const { e, clock } = meeting();
    const [a, b] = e.s.players;
    expectOk(e.markDead(b.id, clock.now, 'admin'));
    send(e, 'vote-box', { type: 'tap', uid: a.uid! }, clock.now);
    expect(send(e, 'vote-box', { type: 'vote', target: 11 }, clock.now + 100)).toMatchObject({ ok: false, error: 'no-such-seat' });
    expect(send(e, 'vote-box', { type: 'vote', target: b.color }, clock.now + 200)).toMatchObject({ ok: false, error: 'target-dead' });
    expectOk(send(e, 'vote-box', { type: 'vote', target: 'skip' }, clock.now + 300));
  });

  it('lets votes change when configured, closing 5 s after the last voter', () => {
    const { e, clock } = meeting();
    expectOk(e.updateSettings({ allowVoteChange: true }, clock.now));
    const alive = e.s.players.filter((p) => p.alive);
    const [a, b, c] = alive;
    expectOk(vote(e, a.uid!, b.color, clock.now));
    expectOk(vote(e, a.uid!, c.color, clock.now + 1000));
    expect(e.s.meeting!.votes[a.id]).toBe(c.id);
    for (const p of alive.slice(1)) expectOk(vote(e, p.uid!, 'skip', clock.now + 2000));
    expect(e.s.meeting!.resolved).toBeNull();
    expect(e.s.meeting!.votingEndsAt).toBe(clock.now + 2300 + 5000);
    e.tick(clock.now + 2300 + 5000);
    expect(e.s.meeting!.resolved).not.toBeNull();
  });

  it('is locked outside voting', () => {
    const { e, clock } = playingGame(8);
    expect(e.stationLocked('vote-box', clock.now)).toBe(true);
    expect(send(e, 'vote-box', { type: 'tap', uid: e.s.players[0].uid! }, clock.now)).toMatchObject({ ok: false, error: 'not-voting' });
  });
});

describe('GM controls', () => {
  it('records a kill with the killer as a secret log line', () => {
    const { e, clock } = playingGame(8);
    const imp = impostors(e)[0];
    const victim = crew(e)[0];
    e.drainLog();
    expectOk(e.markDead(victim.id, clock.now, 'admin', imp.id));
    const kill = e.drainLog().find((l) => l.type === 'kill')!;
    expect(kill.secret).toBe(true);
    expect(kill.data).toMatchObject({ playerId: victim.id, killerId: imp.id });
    expect(e.markDead(crew(e)[1].id, clock.now, 'admin', 'nobody').ok).toBe(false);
  });

  it('stops a meeting without a vote and resumes play', () => {
    const { e, clock } = playingGame(8);
    expectOk(e.forceMeeting(clock.now));
    toVoting(e, clock);
    expectOk(e.endMeeting(clock.now));
    expect(e.s.phase).toBe('playing');
    expect(e.s.meeting).toBeNull();
    expect(e.endMeeting(clock.now).ok).toBe(false);
  });
});

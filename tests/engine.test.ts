import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/server/engine';
import { REACTOR_HOLD_WINDOW_MS } from '../src/shared/constants';
import { T0, completeTaskMsg, crew, expectOk, finishMeeting, impostors, playingGame, seeded, toVoting } from './helpers';

describe('lobby and start', () => {
  it('assigns exactly one impostor and N tasks to everyone', () => {
    const { e } = playingGame(8);
    expect(impostors(e)).toHaveLength(1);
    expect(crew(e)).toHaveLength(7);
    for (const p of e.s.players) {
      expect(p.tasks).toHaveLength(3);
      expect(new Set(p.tasks.map((t) => t.id)).size).toBe(3);
      expect(p.tasks.every((t) => t.fake === (p.role === 'impostor'))).toBe(true);
    }
    expect(e.taskTotals()).toEqual({ done: 0, total: 21 });
  });

  it('refuses to start with too few players', () => {
    const e = new GameEngine({ rng: seeded(), now: T0 });
    e.addPlayer('A', undefined, T0);
    e.addPlayer('B', undefined, T0);
    expect(e.startGame(T0)).toEqual({ ok: false, error: 'need-3-players' });
  });

  it('rejects duplicate names and UIDs, normalizes UIDs', () => {
    const e = new GameEngine({ rng: seeded(), now: T0 });
    expectOk(e.addPlayer('Ana', '04:a1:b2', T0));
    expect(e.addPlayer('ana', undefined, T0)).toMatchObject({ ok: false, error: 'name-taken' });
    expect(e.addPlayer('Bo', '04A1B2', T0)).toMatchObject({ ok: false, error: 'uid-taken' });
    expect(e.resolvePlayer('04 A1 B2')?.name).toBe('Ana');
  });

  it('phone join requires the code and claims a GM-registered name', () => {
    const e = new GameEngine({ rng: seeded(), now: T0 });
    const r = e.addPlayer('Kai', 'AA11', T0);
    expect(e.join('ZZZZ', 'Kai', T0)).toMatchObject({ ok: false, error: 'wrong-code' });
    const j = e.join(e.s.code.toLowerCase(), 'kai', T0);
    expect(j.ok && r.ok && j.player.id === r.player.id).toBe(true);
  });
});

describe('tasks and the global bar', () => {
  it('crew wins when the bar is full, including tasks done by ghosts', () => {
    const { e, clock } = playingGame(8);
    const c = crew(e);
    // Kill one crewmate first; ghosts keep doing tasks.
    expectOk(e.markDead(c[0].id, clock.now, 'admin'));
    for (const p of c) {
      for (const t of p.tasks) {
        const [msg, st] = completeTaskMsg(e, p.id, t.id);
        expectOk(e.handleStation(msg, st, clock.now));
      }
    }
    expect(e.s.phase).toBe('gameOver');
    expect(e.s.result).toMatchObject({ winner: 'crew', reason: 'tasks' });
  });

  it('impostor fake tasks do not move the bar or flash the room', () => {
    const { e, clock } = playingGame(8);
    const imp = impostors(e)[0];
    const t = imp.tasks[0];
    const [msg, st] = completeTaskMsg(e, imp.id, t.id);
    const flashBefore = { ...e.s.roomFlash };
    expectOk(e.handleStation(msg, st, clock.now));
    expect(e.taskTotals().done).toBe(0);
    expect(e.s.roomFlash).toEqual(flashBefore);
  });

  it('rejects a task that is not yours, already done, or the wrong station', () => {
    const { e, clock } = playingGame(8);
    const p = crew(e)[0];
    const notMine = (['fix-wiring', 'scan', 'align-dish', 'upload-data', 'refuel', 'calibrate'] as const).find(
      (id) => !p.tasks.some((t) => t.id === id),
    )!;
    const [msg1, st1] = completeTaskMsg(e, p.id, notMine);
    expect(e.handleStation(msg1, st1, clock.now)).toMatchObject({ ok: false, error: 'not-your-task' });
    const [msg2, st2] = completeTaskMsg(e, p.id, p.tasks[0].id);
    expectOk(e.handleStation(msg2, st2, clock.now));
    expect(e.handleStation(msg2, st2, clock.now)).toMatchObject({ ok: false, error: 'not-your-task' });
    expect(e.handleStation({ ...msg2, stationId: 'medbay-scan' } as never, 'engine-refuel', clock.now)).toMatchObject({ ok: false });
  });

  it('stations are locked outside of playing', () => {
    const { e, clock } = playingGame(8);
    expectOk(e.forceMeeting(clock.now));
    const p = crew(e)[0];
    const [msg, st] = completeTaskMsg(e, p.id, p.tasks[0].id);
    expect(e.handleStation(msg, st, clock.now)).toMatchObject({ ok: false, error: 'locked' });
    expect(e.stationLocked(st, clock.now)).toBe(true);
  });
});

describe('win conditions', () => {
  it('impostor wins when crew <= impostors (8 players: after 6 deaths)', () => {
    const { e, clock } = playingGame(8);
    const c = crew(e);
    for (let i = 0; i < 5; i++) expectOk(e.markDead(c[i].id, clock.now, 'admin'));
    expect(e.s.phase).toBe('playing'); // 2 crew vs 1 impostor
    expectOk(e.markDead(c[5].id, clock.now, 'self'));
    expect(e.s.result).toMatchObject({ winner: 'impostor', reason: 'outnumbered' });
  });

  it('crew wins when the impostor is ejected (after the ejection screen)', () => {
    const { e, clock } = playingGame(5);
    const imp = impostors(e)[0];
    expectOk(e.forceMeeting(clock.now));
    toVoting(e, clock);
    for (const p of e.s.players) expectOk(e.vote(p.id, imp.id, clock.now));
    expect(e.s.meeting!.resolved).toMatchObject({ outcome: 'ejected', ejectedId: imp.id });
    clock.now = e.s.meeting!.resolved!.revealEndsAt;
    e.tick(clock.now);
    expect(e.s.phase).toBe('ejection');
    expect(e.s.ejection).toMatchObject({ playerId: imp.id, wasImpostor: true, remainingImpostors: 0 });
    clock.now = e.s.ejection!.endsAt;
    e.tick(clock.now);
    expect(e.s.result).toMatchObject({ winner: 'crew', reason: 'ejected' });
  });

  it('ejecting a crewmate into parity hands the impostor the win', () => {
    const { e, clock } = playingGame(4); // 3 crew + 1 imp
    const c = crew(e);
    expectOk(e.markDead(c[0].id, clock.now, 'admin')); // 2 crew vs 1
    expectOk(e.forceMeeting(clock.now));
    toVoting(e, clock);
    for (const p of e.s.players.filter((p) => p.alive)) expectOk(e.vote(p.id, c[1].id, clock.now));
    finishMeeting(e, clock);
    expect(e.s.result).toMatchObject({ winner: 'impostor', reason: 'outnumbered' });
  });
});

describe('voting', () => {
  it('a tie ejects no one and play resumes', () => {
    const { e, clock } = playingGame(4);
    const [a, b] = e.s.players;
    expectOk(e.forceMeeting(clock.now));
    toVoting(e, clock);
    expectOk(e.vote(e.s.players[0].id, a.id, clock.now));
    expectOk(e.vote(e.s.players[1].id, a.id, clock.now));
    expectOk(e.vote(e.s.players[2].id, b.id, clock.now));
    expectOk(e.vote(e.s.players[3].id, b.id, clock.now));
    expect(e.s.meeting!.resolved).toMatchObject({ outcome: 'tie', ejectedId: null });
    finishMeeting(e, clock);
    expect(e.s.phase).toBe('playing');
    expect(e.s.players.every((p) => p.alive)).toBe(true);
  });

  it('skip with the most votes ejects no one; no votes at all is a skip', () => {
    const { e, clock } = playingGame(4);
    expectOk(e.forceMeeting(clock.now));
    toVoting(e, clock);
    expectOk(e.vote(e.s.players[0].id, 'skip', clock.now));
    expectOk(e.vote(e.s.players[1].id, 'skip', clock.now));
    expectOk(e.vote(e.s.players[2].id, e.s.players[0].id, clock.now));
    clock.now = e.s.meeting!.votingEndsAt;
    e.tick(clock.now);
    expect(e.s.meeting!.resolved).toMatchObject({ outcome: 'skip' });

    const g = playingGame(4, 99);
    expectOk(g.e.forceMeeting(g.clock.now));
    toVoting(g.e, g.clock);
    g.clock.now = g.e.s.meeting!.votingEndsAt;
    g.e.tick(g.clock.now);
    expect(g.e.s.meeting!.resolved).toMatchObject({ outcome: 'skip', tally: {} });
  });

  it('dead players cannot vote, cannot be voted for, and do not block early resolution', () => {
    const { e, clock } = playingGame(5);
    const [dead, ...rest] = crew(e);
    expectOk(e.markDead(dead.id, clock.now, 'admin'));
    expectOk(e.reportBody(rest[0].id, clock.now));
    expect(e.s.meeting!.bodyIds).toEqual([dead.id]);
    expect(e.player(dead.id)!.deathPublic).toBe(true);
    toVoting(e, clock);
    expect(e.vote(dead.id, 'skip', clock.now)).toEqual({ ok: false, error: 'dead-cannot-vote' });
    expect(e.vote(rest[0].id, dead.id, clock.now)).toEqual({ ok: false, error: 'target-dead' });
    for (const p of e.s.players.filter((p) => p.alive)) expectOk(e.vote(p.id, 'skip', clock.now));
    expect(e.s.meeting!.resolved).not.toBeNull(); // resolved early: all *alive* players voted
  });

  it('cannot vote during discussion or twice', () => {
    const { e, clock } = playingGame(4);
    expectOk(e.forceMeeting(clock.now));
    expect(e.vote(e.s.players[0].id, 'skip', clock.now)).toEqual({ ok: false, error: 'not-voting' });
    toVoting(e, clock);
    expectOk(e.vote(e.s.players[0].id, 'skip', clock.now));
    expect(e.vote(e.s.players[0].id, e.s.players[1].id, clock.now)).toEqual({ ok: false, error: 'already-voted' });
  });

  it('reporting a body with no body is rejected; dead players cannot report', () => {
    const { e, clock } = playingGame(5);
    expect(e.reportBody(e.s.players[0].id, clock.now)).toEqual({ ok: false, error: 'no-body' });
    const c = crew(e);
    expectOk(e.markDead(c[0].id, clock.now, 'self'));
    expect(e.reportBody(c[0].id, clock.now)).toEqual({ ok: false, error: 'dead-cannot-report' });
  });
});

describe('sabotage', () => {
  it('only the impostor can sabotage, and only after the cooldown', () => {
    const { e, clock } = playingGame(5);
    const imp = impostors(e)[0];
    expect(e.triggerSabotage('lights', crew(e)[0].id, clock.now)).toEqual({ ok: false, error: 'not-impostor' });
    expect(e.triggerSabotage('lights', imp.id, clock.now)).toEqual({ ok: false, error: 'sabotage-cooldown' });
    clock.now = e.s.sabotageReadyAt;
    expectOk(e.triggerSabotage('lights', imp.id, clock.now));
    expect(e.triggerSabotage('comms', imp.id, clock.now)).toEqual({ ok: false, error: 'sabotage-active' });
  });

  it('a critical sabotage timer running out wins it for the impostor', () => {
    const { e, clock } = playingGame(5);
    expectOk(e.triggerSabotage('oxygen', 'admin', clock.now));
    expect(e.s.sabotage!.code).toMatch(/^\d{5}$/);
    clock.now = e.s.sabotage!.deadline! - 1;
    e.tick(clock.now);
    expect(e.s.phase).toBe('playing');
    clock.now += 1;
    e.tick(clock.now);
    expect(e.s.result).toMatchObject({ winner: 'impostor', reason: 'oxygen' });
  });

  it('a fixed sabotage clears and restarts the cooldown; lights has no deadline', () => {
    const { e, clock } = playingGame(5);
    expectOk(e.triggerSabotage('lights', 'admin', clock.now));
    expect(e.s.sabotage!.deadline).toBeNull();
    expect(e.handleStation({ type: 'sabotageFixed', stationId: 'comms-panel', kind: 'comms' }, 'comms-panel', clock.now).ok).toBe(false);
    clock.now += 5000;
    expectOk(e.handleStation({ type: 'sabotageFixed', stationId: 'electrical-lights', kind: 'lights' }, 'electrical-lights', clock.now));
    expect(e.s.sabotage).toBeNull();
    expect(e.s.sabotageReadyAt).toBe(clock.now + e.s.settings.sabotageCooldownSec * 1000);
  });

  it('reactor needs both hands within the hold window', () => {
    const { e, clock } = playingGame(5);
    expectOk(e.triggerSabotage('reactor', 'admin', clock.now));
    const hand = (id: 'reactor-hand-a' | 'reactor-hand-b') =>
      e.handleStation({ type: 'sabotageFixed', stationId: id, kind: 'reactor' }, id, clock.now);
    expectOk(hand('reactor-hand-a'));
    expect(e.reactorHands(clock.now)).toEqual({ a: true, b: false });
    clock.now += REACTOR_HOLD_WINDOW_MS + 1;
    expectOk(hand('reactor-hand-b'));
    expect(e.s.sabotage).not.toBeNull(); // A let go too long ago
    clock.now += 300;
    expectOk(hand('reactor-hand-a'));
    expect(e.s.sabotage).toBeNull();
  });

  it('emergency button is blocked during sabotage and cooldown, but a body report clears the sabotage', () => {
    const { e, clock } = playingGame(5);
    expect(e.emergency(null, clock.now)).toEqual({ ok: false, error: 'button-cooldown' });
    clock.now = e.s.emergencyReadyAt;
    expectOk(e.triggerSabotage('reactor', 'admin', clock.now));
    expect(e.emergency(null, clock.now)).toEqual({ ok: false, error: 'sabotage-active' });
    const c = crew(e);
    expectOk(e.markDead(c[0].id, clock.now, 'admin'));
    expectOk(e.reportBody(c[1].id, clock.now));
    expect(e.s.sabotage).toBeNull();
    expect(e.s.phase).toBe('meeting');
  });
});

describe('admin advance', () => {
  it('steps through every timed phase', () => {
    const { e, clock } = playingGame(4);
    expectOk(e.forceMeeting(clock.now));
    expectOk(e.advance(clock.now));
    expect(e.s.phase).toBe('voting');
    expectOk(e.advance(clock.now));
    expect(e.s.meeting!.resolved).not.toBeNull();
    expectOk(e.advance(clock.now));
    expect(e.s.phase).toBe('ejection');
    expectOk(e.advance(clock.now));
    expect(e.s.phase).toBe('playing');
  });
});

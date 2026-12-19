import { GameEngine } from '../src/server/engine';
import { TASKS } from '../src/shared/constants';
import type { StationToServer } from '../src/shared/protocol';

/** Deterministic PRNG (mulberry32). */
export function seeded(seed = 42) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const T0 = 1_700_000_000_000;

/** A started game, already in "playing", with n players. Returns engine and a mutable clock. */
export function playingGame(n = 8, seed = 7) {
  const e = new GameEngine({ rng: seeded(seed), now: T0 });
  for (let i = 0; i < n; i++) {
    const r = e.addPlayer(`P${i + 1}`, `UID${i + 1}`, T0);
    if (!r.ok) throw new Error(r.error);
  }
  const clock = { now: T0 };
  expectOk(e.startGame(clock.now));
  clock.now += e.s.settings.roleRevealSec * 1000;
  e.tick(clock.now);
  if (e.s.phase !== 'playing') throw new Error('not playing');
  return { e, clock };
}

export function expectOk(r: { ok: boolean; error?: string }) {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}`);
}

export function impostors(e: GameEngine) {
  return e.s.players.filter((p) => p.role === 'impostor');
}
export function crew(e: GameEngine) {
  return e.s.players.filter((p) => p.role === 'crew');
}

export function completeTaskMsg(e: GameEngine, playerId: string, taskId: keyof typeof TASKS): [StationToServer, string] {
  const p = e.player(playerId)!;
  const st = TASKS[taskId].stationId;
  return [{ type: 'taskComplete', stationId: st, playerId: p.uid!, taskId }, st];
}

/** Advance the clock through the meeting splash + discussion into voting. */
export function toVoting(e: GameEngine, clock: { now: number }) {
  const m = e.s.meeting!;
  clock.now = m.discussionEndsAt;
  e.tick(clock.now);
  if (e.s.phase !== 'voting') throw new Error(`expected voting, got ${e.s.phase}`);
}

/** Run reveal + ejection to completion. */
export function finishMeeting(e: GameEngine, clock: { now: number }) {
  clock.now = e.s.meeting!.resolved!.revealEndsAt;
  e.tick(clock.now);
  if (e.s.phase !== 'ejection') throw new Error(`expected ejection, got ${e.s.phase}`);
  clock.now = e.s.ejection!.endsAt;
  e.tick(clock.now);
}

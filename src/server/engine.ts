// Authoritative, in-memory game state machine. Pure logic: time is always passed in,
// randomness is injectable. The Hub wraps it with sockets, timers and persistence.
import {
  CRITICAL_SABOTAGES,
  MAX_PLAYERS,
  PLAYER_COLORS,
  REACTOR_HOLD_WINDOW_MS,
  ROOMS,
  SABOTAGE_LABEL,
  SABOTAGE_ROOM,
  STATIONS,
  STATION_BY_ID,
  STATION_TIMEOUT_MS,
  TASKS,
  TASK_IDS,
  type RoomId,
  type SabotageKind,
  type TaskId,
} from '../shared/constants';
import { LED_COLORS, type LedPattern, type ServerToStation, type StationToServer } from '../shared/protocol';
import {
  DEFAULT_SETTINGS,
  SettingsSchema,
  type AudioSettings,
  type LogEntry,
  type Phase,
  type Role,
  type Settings,
  type VoteTarget,
  type WinReason,
  type Winner,
} from '../shared/views';

export type Rng = () => number;

export interface PlayerTask {
  id: TaskId;
  done: boolean;
  fake: boolean;
  pct: number;
}

export interface PlayerState {
  id: string;
  name: string;
  color: number;
  uid: string | null;
  token: string;
  role: Role | null;
  alive: boolean;
  /** Death is known to everyone (reported at a meeting, or ejected). */
  deathPublic: boolean;
  diedAt: number | null;
  tasks: PlayerTask[];
  connected: number;
}

export interface StationState {
  id: string;
  via: 'ws' | 'http' | null;
  wsConnected: boolean;
  lastSeen: number | null;
  fw: string | null;
  lastSeq: number | null;
  kicked: boolean;
  rssi: number | null;
  messages: number;
}

export interface SabotageState {
  kind: SabotageKind;
  startedAt: number;
  deadline: number | null;
  triggeredBy: string; // player id or "admin"
  code: string | null;
  handsAt: { a: number; b: number };
}

export interface MeetingState {
  no: number;
  reason: 'emergency' | 'body';
  callerId: string | null;
  bodyIds: string[];
  splashEndsAt: number;
  discussionEndsAt: number;
  votingEndsAt: number;
  votes: Record<string, VoteTarget>;
  resolved: null | {
    tally: Record<string, number>;
    outcome: 'ejected' | 'tie' | 'skip';
    ejectedId: string | null;
    revealEndsAt: number;
  };
}

export interface EjectionState {
  playerId: string | null;
  outcome: 'ejected' | 'tie' | 'skip';
  wasImpostor: boolean;
  remainingImpostors: number;
  endsAt: number;
}

export interface GameState {
  gameId: string | null;
  code: string;
  phase: Phase;
  phaseStartedAt: number;
  players: PlayerState[];
  settings: Settings;
  audio: AudioSettings;
  stations: Record<string, StationState>;
  roomFlash: Record<RoomId, number>;
  roleRevealEndsAt: number | null;
  sabotage: SabotageState | null;
  sabotageReadyAt: number;
  emergencyReadyAt: number;
  meeting: MeetingState | null;
  meetingCount: number;
  ejection: EjectionState | null;
  result: { winner: Winner; reason: WinReason; at: number } | null;
}

export type Result = { ok: true } | { ok: false; error: string };
const OK: Result = { ok: true };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

export interface StationOut {
  stationId: string | '*';
  msg: ServerToStation;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

function uuid(rng: Rng): string {
  const h = () => Math.floor(rng() * 0x10000).toString(16).padStart(4, '0');
  return `${h()}${h()}-${h()}-4${h().slice(1)}-${((8 + Math.floor(rng() * 4)).toString(16))}${h().slice(1)}-${h()}${h()}${h()}`;
}

export function normalizeUid(uid: string): string {
  return uid.replace(/[^0-9a-zA-Z]/g, '').toUpperCase();
}

export class GameEngine {
  s: GameState;
  /** Bumped on every mutation; the Hub broadcasts when it changes. */
  version = 0;
  private rng: Rng;
  private logBuf: LogEntry[] = [];
  private outBuf: StationOut[] = [];
  private logSeq = 0;
  private nextPlayerNo = 1;

  constructor(opts: { rng?: Rng; now?: number } = {}) {
    this.rng = opts.rng ?? Math.random;
    const now = opts.now ?? Date.now();
    this.s = {
      gameId: null,
      code: this.makeCode(),
      phase: 'lobby',
      phaseStartedAt: now,
      players: [],
      settings: { ...DEFAULT_SETTINGS },
      audio: { muted: false, volume: 0.8 },
      stations: Object.fromEntries(
        STATIONS.map((d) => [
          d.id,
          { id: d.id, via: null, wsConnected: false, lastSeen: null, fw: null, lastSeq: null, kicked: false, rssi: null, messages: 0 },
        ]),
      ),
      roomFlash: Object.fromEntries(ROOMS.map((r) => [r, 0])) as Record<RoomId, number>,
      roleRevealEndsAt: null,
      sabotage: null,
      sabotageReadyAt: 0,
      emergencyReadyAt: 0,
      meeting: null,
      meetingCount: 0,
      ejection: null,
      result: null,
    };
  }

  // ---------- outputs ----------

  drainLog(): LogEntry[] {
    const l = this.logBuf;
    this.logBuf = [];
    return l;
  }

  drainStationOut(): StationOut[] {
    const o = this.outBuf;
    this.outBuf = [];
    return o;
  }

  private log(now: number, type: string, text: string, data: Record<string, unknown> = {}) {
    this.logBuf.push({ seq: ++this.logSeq, at: now, type, text, data: { gameId: this.s.gameId, ...data } });
  }

  private led(stationId: string, pattern: LedPattern, reason?: string) {
    this.outBuf.push({ stationId, msg: { type: 'ledState', pattern, color: LED_COLORS[pattern], reason } });
  }

  private changed() {
    this.version++;
  }

  // ---------- helpers ----------

  private makeCode(): string {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_ALPHABET[Math.floor(this.rng() * CODE_ALPHABET.length)];
    return c;
  }

  private shuffle<T>(arr: T[]): T[] {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  player(id: string | null | undefined): PlayerState | undefined {
    if (!id) return undefined;
    return this.s.players.find((p) => p.id === id);
  }

  playerByToken(token: string): PlayerState | undefined {
    return this.s.players.find((p) => p.token === token);
  }

  /** Station messages carry an RFID UID (or a raw player id). */
  resolvePlayer(ref: string | undefined): PlayerState | undefined {
    if (!ref) return undefined;
    const n = normalizeUid(ref);
    return this.s.players.find((p) => p.uid !== null && p.uid === n) ?? this.player(ref);
  }

  name(id: string | null): string {
    return this.player(id)?.name ?? (id === 'admin' ? 'GM' : 'unknown');
  }

  taskTotals(): { done: number; total: number } {
    let done = 0;
    let total = 0;
    for (const p of this.s.players) {
      if (p.role !== 'crew') continue;
      for (const t of p.tasks) {
        if (t.fake) continue;
        total++;
        if (t.done) done++;
      }
    }
    return { done, total };
  }

  aliveCounts() {
    let crew = 0;
    let impostors = 0;
    for (const p of this.s.players) {
      if (!p.alive) continue;
      if (p.role === 'impostor') impostors++;
      else if (p.role === 'crew') crew++;
    }
    return { crew, impostors };
  }

  isStationOnline(id: string, now: number): boolean {
    const st = this.s.stations[id];
    if (!st || st.kicked) return false;
    if (st.wsConnected) return true;
    return st.lastSeen !== null && now - st.lastSeen < STATION_TIMEOUT_MS;
  }

  /** Whether a station should refuse player input right now. */
  stationLocked(id: string, now: number): boolean {
    const def = STATION_BY_ID[id];
    if (!def) return true;
    const { phase, sabotage } = this.s;
    if (def.kind === 'task') return phase !== 'playing';
    if (def.kind === 'sabotage') return !(phase === 'playing' && sabotage?.kind === def.sabotage);
    // emergency button
    return phase !== 'playing' || sabotage !== null || now < this.s.emergencyReadyAt;
  }

  // ---------- lobby ----------

  addPlayer(name: string, uid: string | undefined, now: number): { ok: true; player: PlayerState } | { ok: false; error: string } {
    if (this.s.phase !== 'lobby') return fail('game-in-progress');
    if (this.s.players.length >= MAX_PLAYERS) return fail('lobby-full');
    const clean = name.trim().slice(0, 16);
    if (!clean) return fail('name-required');
    if (this.s.players.some((p) => p.name.toLowerCase() === clean.toLowerCase())) return fail('name-taken');
    const nuid = uid ? normalizeUid(uid) : null;
    if (nuid && this.s.players.some((p) => p.uid === nuid)) return fail('uid-taken');
    const used = new Set(this.s.players.map((p) => p.color));
    const color = PLAYER_COLORS.findIndex((_, i) => !used.has(i));
    const player: PlayerState = {
      id: `p${this.nextPlayerNo++}`,
      name: clean,
      color,
      uid: nuid || null,
      token: uuid(this.rng),
      role: null,
      alive: true,
      deathPublic: false,
      diedAt: null,
      tasks: [],
      connected: 0,
    };
    this.s.players.push(player);
    this.log(now, 'playerJoined', `${clean} joined (${PLAYER_COLORS[color].name})`, { playerId: player.id });
    this.changed();
    return { ok: true, player };
  }

  /** Phone join: claim a GM-registered player with the same name, or create one. */
  join(code: string, name: string, now: number): { ok: true; player: PlayerState } | { ok: false; error: string } {
    if (code.trim().toUpperCase() !== this.s.code) return fail('wrong-code');
    const existing = this.s.players.find((p) => p.name.toLowerCase() === name.trim().toLowerCase());
    if (existing) {
      if (existing.connected > 0) return fail('name-taken');
      return { ok: true, player: existing };
    }
    return this.addPlayer(name, undefined, now);
  }

  updatePlayer(id: string, patch: { name?: string; uid?: string | null; color?: number }, now: number): Result {
    const p = this.player(id);
    if (!p) return fail('no-such-player');
    if (patch.name !== undefined) {
      const clean = patch.name.trim().slice(0, 16);
      if (!clean) return fail('name-required');
      if (this.s.players.some((o) => o !== p && o.name.toLowerCase() === clean.toLowerCase())) return fail('name-taken');
      p.name = clean;
    }
    if (patch.uid !== undefined) {
      const n = patch.uid ? normalizeUid(patch.uid) : null;
      if (n && this.s.players.some((o) => o !== p && o.uid === n)) return fail('uid-taken');
      p.uid = n || null;
    }
    if (patch.color !== undefined) {
      if (this.s.phase !== 'lobby') return fail('game-in-progress');
      const other = this.s.players.find((o) => o.color === patch.color);
      if (other && other !== p) other.color = p.color; // swap
      p.color = patch.color;
    }
    this.log(now, 'playerUpdated', `${p.name} updated`, { playerId: id });
    this.changed();
    return OK;
  }

  removePlayer(id: string, now: number): Result {
    if (this.s.phase !== 'lobby') return fail('game-in-progress');
    const i = this.s.players.findIndex((p) => p.id === id);
    if (i < 0) return fail('no-such-player');
    const [p] = this.s.players.splice(i, 1);
    this.log(now, 'playerRemoved', `${p.name} removed`, { playerId: id });
    this.changed();
    return OK;
  }

  updateSettings(patch: Partial<Settings>, now: number): Result {
    const next = SettingsSchema.safeParse({ ...this.s.settings, ...patch });
    if (!next.success) return fail('invalid-settings');
    this.s.settings = next.data;
    this.log(now, 'settings', 'Settings changed', { patch });
    this.changed();
    return OK;
  }

  setAudio(patch: Partial<AudioSettings>): Result {
    this.s.audio = { ...this.s.audio, ...patch };
    this.changed();
    return OK;
  }

  newCode(now: number): Result {
    this.s.code = this.makeCode();
    this.log(now, 'code', `Join code is now ${this.s.code}`);
    this.changed();
    return OK;
  }

  // ---------- game flow ----------

  minPlayers(): number {
    return this.s.settings.impostorCount * 2 + 1;
  }

  startGame(now: number): Result {
    if (this.s.phase !== 'lobby') return fail('not-in-lobby');
    const { impostorCount, tasksPerPlayer, roleRevealSec } = this.s.settings;
    if (this.s.players.length < this.minPlayers()) return fail(`need-${this.minPlayers()}-players`);
    const order = this.shuffle(this.s.players);
    const impostors = new Set(order.slice(0, impostorCount).map((p) => p.id));
    for (const p of this.s.players) {
      p.role = impostors.has(p.id) ? 'impostor' : 'crew';
      p.alive = true;
      p.deathPublic = false;
      p.diedAt = null;
      const picks = this.shuffle([...TASK_IDS]).slice(0, Math.min(tasksPerPlayer, TASK_IDS.length));
      p.tasks = picks.map((id) => ({ id, done: false, fake: p.role === 'impostor', pct: 0 }));
    }
    this.s.gameId = uuid(this.rng);
    this.s.result = null;
    this.s.meeting = null;
    this.s.ejection = null;
    this.s.sabotage = null;
    this.s.meetingCount = 0;
    this.s.roomFlash = Object.fromEntries(ROOMS.map((r) => [r, 0])) as Record<RoomId, number>;
    this.setPhase('roleReveal', now);
    this.s.roleRevealEndsAt = now + roleRevealSec * 1000;
    this.log(now, 'gameStarted', `Game started with ${this.s.players.length} players`, {
      code: this.s.code,
      settings: this.s.settings,
      players: this.s.players.map((p) => ({ id: p.id, name: p.name, color: p.color, uid: p.uid, role: p.role })),
    });
    this.changed();
    return OK;
  }

  resetGame(now: number): Result {
    for (const p of this.s.players) {
      p.role = null;
      p.alive = true;
      p.deathPublic = false;
      p.diedAt = null;
      p.tasks = [];
    }
    if (this.s.sabotage) this.broadcastSabotageClear();
    this.s.gameId = null;
    this.s.sabotage = null;
    this.s.meeting = null;
    this.s.ejection = null;
    this.s.result = null;
    this.s.roleRevealEndsAt = null;
    this.setPhase('lobby', now);
    this.log(now, 'reset', 'Game reset to lobby');
    this.changed();
    return OK;
  }

  private setPhase(phase: Phase, now: number) {
    this.s.phase = phase;
    this.s.phaseStartedAt = now;
  }

  private beginPlaying(now: number) {
    this.setPhase('playing', now);
    this.s.roleRevealEndsAt = null;
    this.s.sabotageReadyAt = now + this.s.settings.sabotageCooldownSec * 1000;
    this.s.emergencyReadyAt = now + this.s.settings.emergencyCooldownSec * 1000;
    this.log(now, 'phase', 'Playing');
  }

  private endGame(winner: Winner, reason: WinReason, now: number) {
    if (this.s.sabotage) this.broadcastSabotageClear();
    this.s.sabotage = null;
    this.s.result = { winner, reason, at: now };
    this.s.meeting = null;
    this.s.ejection = null;
    this.setPhase('gameOver', now);
    this.log(now, 'gameOver', `${winner === 'crew' ? 'Crew' : 'Impostor'} wins (${reason})`, {
      winner,
      reason,
      players: this.s.players.map((p) => ({ id: p.id, role: p.role, alive: p.alive })),
    });
    this.changed();
  }

  adminEndGame(winner: Winner, now: number): Result {
    if (this.s.phase === 'lobby' || this.s.phase === 'gameOver') return fail('no-game');
    this.endGame(winner, 'admin', now);
    return OK;
  }

  /** Returns true if the game ended. Only call where a win may take effect (not mid-meeting). */
  private checkWin(now: number): boolean {
    const { crew, impostors } = this.aliveCounts();
    if (impostors === 0) {
      this.endGame('crew', 'ejected', now);
      return true;
    }
    if (crew <= impostors) {
      this.endGame('impostor', 'outnumbered', now);
      return true;
    }
    const t = this.taskTotals();
    if (t.total > 0 && t.done >= t.total) {
      this.endGame('crew', 'tasks', now);
      return true;
    }
    return false;
  }

  // ---------- deaths ----------

  markDead(id: string, now: number, by: 'admin' | 'self'): Result {
    const p = this.player(id);
    if (!p) return fail('no-such-player');
    if (!['playing', 'meeting', 'voting'].includes(this.s.phase)) return fail('not-playing');
    if (!p.alive) return fail('already-dead');
    if (by === 'self' && p.role === 'impostor') return fail('impostors-cannot-die');
    if (by === 'self' && this.s.phase !== 'playing') return fail('not-playing');
    p.alive = false;
    p.diedAt = now;
    // Votes from a player who dies mid-meeting no longer count.
    if (this.s.meeting && !this.s.meeting.resolved) delete this.s.meeting.votes[p.id];
    this.log(now, 'death', `${p.name} is dead (reported by ${by === 'admin' ? 'GM' : 'player'})`, { playerId: id, by });
    this.changed();
    if (this.s.phase === 'playing') this.checkWin(now);
    else if (this.s.phase === 'voting') this.maybeResolveEarly(now);
    return OK;
  }

  revive(id: string, now: number): Result {
    const p = this.player(id);
    if (!p) return fail('no-such-player');
    if (p.alive) return fail('not-dead');
    if (this.s.phase === 'lobby' || this.s.phase === 'gameOver') return fail('not-playing');
    p.alive = true;
    p.deathPublic = false;
    p.diedAt = null;
    this.log(now, 'revive', `${p.name} revived by GM`, { playerId: id });
    this.changed();
    return OK;
  }

  // ---------- meetings ----------

  private startMeeting(reason: 'emergency' | 'body', callerId: string | null, now: number) {
    const st = this.s.settings;
    if (this.s.sabotage) {
      this.log(now, 'sabotageCleared', `${SABOTAGE_LABEL[this.s.sabotage.kind]} sabotage cleared by meeting`, { kind: this.s.sabotage.kind });
      this.broadcastSabotageClear();
      this.s.sabotage = null;
    }
    const bodyIds = this.s.players.filter((p) => !p.alive && !p.deathPublic).map((p) => p.id);
    for (const p of this.s.players) if (!p.alive) p.deathPublic = true;
    const splashEndsAt = now + st.meetingSplashSec * 1000;
    const discussionEndsAt = splashEndsAt + st.discussionSec * 1000;
    this.s.meetingCount++;
    this.s.meeting = {
      no: this.s.meetingCount,
      reason,
      callerId,
      bodyIds,
      splashEndsAt,
      discussionEndsAt,
      votingEndsAt: discussionEndsAt + st.votingSec * 1000,
      votes: {},
      resolved: null,
    };
    this.setPhase('meeting', now);
    this.log(now, 'meeting', reason === 'body' ? `Body reported by ${this.name(callerId)}` : `Emergency meeting called by ${callerId ? this.name(callerId) : 'button'}`, {
      reason,
      callerId,
      bodyIds,
      meetingNo: this.s.meetingCount,
    });
    this.changed();
  }

  emergency(callerId: string | null, now: number): Result {
    if (this.s.phase !== 'playing') return fail('not-playing');
    if (this.s.sabotage) return fail('sabotage-active');
    if (now < this.s.emergencyReadyAt) return fail('button-cooldown');
    const caller = this.player(callerId);
    if (callerId && !caller) return fail('unknown-player');
    if (caller && !caller.alive) return fail('dead-cannot-call');
    this.startMeeting('emergency', callerId, now);
    return OK;
  }

  forceMeeting(now: number): Result {
    if (this.s.phase !== 'playing') return fail('not-playing');
    this.startMeeting('emergency', null, now);
    return OK;
  }

  reportBody(reporterId: string | null, now: number): Result {
    if (this.s.phase !== 'playing') return fail('not-playing');
    const reporter = this.player(reporterId);
    if (reporterId && !reporter) return fail('unknown-player');
    if (reporter && !reporter.alive) return fail('dead-cannot-report');
    if (!this.s.players.some((p) => !p.alive && !p.deathPublic)) return fail('no-body');
    this.startMeeting('body', reporterId, now);
    return OK;
  }

  vote(voterId: string, target: VoteTarget, now: number): Result {
    const m = this.s.meeting;
    if (this.s.phase !== 'voting' || !m || m.resolved) return fail('not-voting');
    const voter = this.player(voterId);
    if (!voter) return fail('no-such-player');
    if (!voter.alive) return fail('dead-cannot-vote');
    if (m.votes[voterId] !== undefined) return fail('already-voted');
    if (target !== 'skip') {
      const t = this.player(target);
      if (!t) return fail('no-such-target');
      if (!t.alive) return fail('target-dead');
    }
    m.votes[voterId] = target;
    this.log(now, 'vote', `${voter.name} voted`, { voterId, target, meetingNo: m.no });
    this.changed();
    this.maybeResolveEarly(now);
    return OK;
  }

  private maybeResolveEarly(now: number) {
    const m = this.s.meeting;
    if (!m || m.resolved || this.s.phase !== 'voting') return;
    const alive = this.s.players.filter((p) => p.alive);
    if (alive.every((p) => m.votes[p.id] !== undefined)) this.resolveVotes(now);
  }

  private resolveVotes(now: number) {
    const m = this.s.meeting!;
    const tally: Record<string, number> = {};
    for (const [voter, target] of Object.entries(m.votes)) {
      if (!this.player(voter)?.alive) continue;
      tally[target] = (tally[target] ?? 0) + 1;
    }
    let max = 0;
    let leaders: string[] = [];
    for (const [target, n] of Object.entries(tally)) {
      if (n > max) {
        max = n;
        leaders = [target];
      } else if (n === max) leaders.push(target);
    }
    let outcome: 'ejected' | 'tie' | 'skip';
    let ejectedId: string | null = null;
    if (max === 0 || (leaders.length === 1 && leaders[0] === 'skip')) outcome = 'skip';
    else if (leaders.length > 1) outcome = 'tie';
    else {
      outcome = 'ejected';
      ejectedId = leaders[0];
    }
    const voteCount = Object.keys(m.votes).length;
    // Reveal: 1.5s lead-in, 0.6s per vote flying in, then 3s to read the tally.
    const revealEndsAt = now + 1500 + voteCount * 600 + 3000;
    m.resolved = { tally, outcome, ejectedId, revealEndsAt };
    this.log(now, 'votesResolved', outcome === 'ejected' ? `Vote result: eject ${this.name(ejectedId)}` : `Vote result: ${outcome}`, {
      meetingNo: m.no,
      votes: m.votes,
      tally,
      outcome,
      ejectedId,
    });
    this.changed();
  }

  private beginEjection(now: number) {
    const r = this.s.meeting!.resolved!;
    let wasImpostor = false;
    if (r.ejectedId) {
      const p = this.player(r.ejectedId)!;
      p.alive = false;
      p.deathPublic = true;
      p.diedAt = now;
      wasImpostor = p.role === 'impostor';
    }
    this.s.ejection = {
      playerId: r.ejectedId,
      outcome: r.outcome,
      wasImpostor,
      remainingImpostors: this.aliveCounts().impostors,
      endsAt: now + this.s.settings.ejectionSec * 1000,
    };
    this.setPhase('ejection', now);
    this.log(now, 'ejection', r.ejectedId ? `${this.name(r.ejectedId)} was ejected` : 'No one was ejected', {
      playerId: r.ejectedId,
      wasImpostor,
    });
    this.changed();
  }

  private finishEjection(now: number) {
    this.s.meeting = null;
    this.s.ejection = null;
    // Any death not yet public becomes public now too (they were revealed at the meeting).
    if (this.checkWin(now)) return;
    this.setPhase('playing', now);
    this.s.sabotageReadyAt = now + this.s.settings.sabotageCooldownSec * 1000;
    this.s.emergencyReadyAt = now + this.s.settings.emergencyCooldownSec * 1000;
    this.log(now, 'phase', 'Back to playing');
    this.changed();
  }

  // ---------- sabotage ----------

  triggerSabotage(kind: SabotageKind, by: string, now: number): Result {
    if (this.s.phase !== 'playing') return fail('not-playing');
    if (this.s.sabotage) return fail('sabotage-active');
    if (by !== 'admin') {
      const p = this.player(by);
      if (!p || p.role !== 'impostor') return fail('not-impostor');
      if (now < this.s.sabotageReadyAt) return fail('sabotage-cooldown');
    }
    const critical = CRITICAL_SABOTAGES.includes(kind);
    const deadline = critical ? now + this.s.settings.criticalSabotageSec * 1000 : null;
    const code = kind === 'oxygen' ? String(Math.floor(this.rng() * 90000) + 10000) : null;
    this.s.sabotage = { kind, startedAt: now, deadline, triggeredBy: by, code, handsAt: { a: 0, b: 0 } };
    const deadlineMs = deadline ? deadline - now : 0;
    for (const d of STATIONS) {
      const msg: ServerToStation = { type: 'sabotageActive', kind, deadlineMs };
      if (kind === 'oxygen' && d.sabotage === 'oxygen') msg.code = code!;
      this.outBuf.push({ stationId: d.id, msg });
      if (d.sabotage === kind) this.led(d.id, 'alarm', 'sabotage');
    }
    this.log(now, 'sabotage', `${SABOTAGE_LABEL[kind]} sabotaged by ${this.name(by)}`, { kind, by, deadline, code });
    this.changed();
    return OK;
  }

  private broadcastSabotageClear() {
    this.outBuf.push({ stationId: '*', msg: { type: 'sabotageActive', kind: 'none', deadlineMs: 0 } });
    const kind = this.s.sabotage?.kind;
    for (const d of STATIONS) if (d.sabotage === kind) this.led(d.id, 'idle', 'fixed');
  }

  private fixSabotage(now: number, by: string) {
    const sab = this.s.sabotage!;
    this.broadcastSabotageClear();
    this.s.sabotage = null;
    this.s.sabotageReadyAt = now + this.s.settings.sabotageCooldownSec * 1000;
    this.log(now, 'sabotageFixed', `${SABOTAGE_LABEL[sab.kind]} fixed (${by})`, { kind: sab.kind, by, tookMs: now - sab.startedAt });
    this.changed();
  }

  clearSabotage(now: number): Result {
    if (!this.s.sabotage) return fail('no-sabotage');
    this.fixSabotage(now, 'GM');
    return OK;
  }

  // ---------- stations ----------

  /** Bookkeeping for any message from a station. */
  touchStation(id: string, now: number, via: 'ws' | 'http', seq?: number, rssi?: number) {
    const st = this.s.stations[id];
    if (!st) return;
    const wasOnline = this.isStationOnline(id, now);
    st.lastSeen = now;
    st.via = via;
    st.messages++;
    if (seq !== undefined) st.lastSeq = seq;
    if (rssi !== undefined) st.rssi = rssi;
    if (!wasOnline && this.isStationOnline(id, now)) this.changed();
  }

  setStationSocket(id: string, connected: boolean, now: number) {
    const st = this.s.stations[id];
    if (!st) return;
    st.wsConnected = connected;
    if (connected) {
      st.lastSeen = now;
      st.via = 'ws';
    }
    this.log(now, connected ? 'stationOnline' : 'stationOffline', `Station ${id} ${connected ? 'connected' : 'disconnected'}`, { stationId: id });
    this.changed();
  }

  setStationKicked(id: string, kicked: boolean, now: number): Result {
    const st = this.s.stations[id];
    if (!st) return fail('no-such-station');
    st.kicked = kicked;
    if (kicked) st.wsConnected = false;
    this.log(now, 'stationKick', `Station ${id} ${kicked ? 'kicked' : 'allowed'}`, { stationId: id });
    this.changed();
    return OK;
  }

  handleStation(msg: StationToServer, stationId: string, now: number): Result {
    const def = STATION_BY_ID[stationId];
    if (!def) return fail('unknown-station');
    const st = this.s.stations[stationId];
    if (st.kicked) return fail('station-kicked');

    switch (msg.type) {
      case 'heartbeat':
        return OK;
      case 'hello':
        st.fw = msg.fw;
        this.changed();
        if (msg.room !== def.room) return fail('room-mismatch');
        return OK;
      case 'taskProgress': {
        const p = this.resolvePlayer(msg.playerId);
        if (!p) return this.unknownPass(stationId, msg.playerId, now);
        if (this.s.phase !== 'playing') return this.stationError(stationId, 'locked', 'locked');
        const task = p.tasks.find((t) => t.id === def.taskId && !t.done);
        if (!task) return this.stationError(stationId, 'not-your-task');
        task.pct = msg.pct;
        this.led(stationId, 'progress', 'in-progress');
        return OK;
      }
      case 'taskComplete': {
        if (def.kind !== 'task' || def.taskId !== msg.taskId) return this.stationError(stationId, 'wrong-task');
        const p = this.resolvePlayer(msg.playerId);
        if (!p) return this.unknownPass(stationId, msg.playerId, now);
        if (this.s.phase !== 'playing') return this.stationError(stationId, 'locked', 'locked');
        const task = p.tasks.find((t) => t.id === msg.taskId && !t.done);
        if (!task) return this.stationError(stationId, 'not-your-task');
        task.done = true;
        task.pct = 100;
        this.led(stationId, 'success', 'task-done');
        if (!task.fake) {
          this.s.roomFlash[def.room]++;
          const t = this.taskTotals();
          this.log(now, 'taskComplete', `${p.name} completed ${TASKS[task.id].name} (${t.done}/${t.total})`, {
            playerId: p.id,
            taskId: task.id,
            stationId,
          });
          this.changed();
          this.checkWin(now);
        } else {
          this.log(now, 'fakeTask', `${p.name} faked ${TASKS[task.id].name}`, { playerId: p.id, taskId: task.id });
          this.changed();
        }
        return OK;
      }
      case 'sabotageFixed': {
        const sab = this.s.sabotage;
        if (def.kind !== 'sabotage' || def.sabotage !== msg.kind) return this.stationError(stationId, 'wrong-station');
        if (!sab || sab.kind !== msg.kind || this.s.phase !== 'playing') return this.stationError(stationId, 'nothing-to-fix');
        if (msg.kind === 'reactor') {
          const hand = stationId === 'reactor-hand-a' ? 'a' : 'b';
          sab.handsAt[hand] = now;
          const other = hand === 'a' ? sab.handsAt.b : sab.handsAt.a;
          if (other > 0 && now - other <= REACTOR_HOLD_WINDOW_MS) {
            this.fixSabotage(now, 'both hands');
          } else {
            this.led(stationId, 'progress', 'waiting-for-partner');
            this.changed();
          }
          return OK;
        }
        this.fixSabotage(now, stationId);
        return OK;
      }
      case 'emergencyButton': {
        const caller = msg.playerId ? this.resolvePlayer(msg.playerId) : undefined;
        if (msg.playerId && !caller) return this.unknownPass(stationId, msg.playerId, now);
        const r = this.emergency(caller?.id ?? null, now);
        if (!r.ok) return this.stationError(stationId, r.error);
        this.led(stationId, 'alarm', 'meeting');
        return r;
      }
      case 'reportBody': {
        const reporter = this.resolvePlayer(msg.playerId);
        if (!reporter) return this.unknownPass(stationId, msg.playerId, now);
        const r = this.reportBody(reporter.id, now);
        if (!r.ok) return this.stationError(stationId, r.error);
        this.led(stationId, 'alarm', 'body-reported');
        return r;
      }
    }
  }

  /** Unregistered passes show up in the admin log so the GM can copy the UID. */
  private unknownPass(stationId: string, ref: string, now: number): Result {
    this.log(now, 'unknownPass', `Unknown pass ${normalizeUid(ref)} tapped at ${stationId}`, { uid: normalizeUid(ref), stationId });
    return this.stationError(stationId, 'unknown-pass');
  }

  private stationError(stationId: string, error: string, pattern: LedPattern = 'error'): Result {
    this.led(stationId, pattern, error.slice(0, 32));
    return fail(error);
  }

  /** Reactor hand state for the TV: held = pressed within the window. */
  reactorHands(now: number): { a: boolean; b: boolean } | null {
    const sab = this.s.sabotage;
    if (!sab || sab.kind !== 'reactor') return null;
    return {
      a: sab.handsAt.a > 0 && now - sab.handsAt.a <= REACTOR_HOLD_WINDOW_MS,
      b: sab.handsAt.b > 0 && now - sab.handsAt.b <= REACTOR_HOLD_WINDOW_MS,
    };
  }

  // ---------- admin "advance" ----------

  advance(now: number): Result {
    switch (this.s.phase) {
      case 'roleReveal':
        this.beginPlaying(now);
        break;
      case 'meeting': {
        const m = this.s.meeting!;
        m.discussionEndsAt = now;
        m.votingEndsAt = now + this.s.settings.votingSec * 1000;
        this.setPhase('voting', now);
        break;
      }
      case 'voting':
        if (!this.s.meeting!.resolved) this.resolveVotes(now);
        else this.beginEjection(now);
        break;
      case 'ejection':
        this.finishEjection(now);
        break;
      default:
        return fail('nothing-to-advance');
    }
    this.changed();
    return OK;
  }

  // ---------- clock ----------

  tick(now: number): void {
    const s = this.s;
    switch (s.phase) {
      case 'roleReveal':
        if (s.roleRevealEndsAt !== null && now >= s.roleRevealEndsAt) {
          this.beginPlaying(now);
          this.changed();
        }
        break;
      case 'playing': {
        const sab = s.sabotage;
        if (sab?.deadline && now >= sab.deadline) {
          this.log(now, 'sabotageWin', `${SABOTAGE_LABEL[sab.kind]} timer ran out`, { kind: sab.kind });
          this.endGame('impostor', sab.kind === 'reactor' ? 'reactor' : 'oxygen', now);
        }
        break;
      }
      case 'meeting':
        if (s.meeting && now >= s.meeting.discussionEndsAt) {
          this.setPhase('voting', now);
          this.log(now, 'phase', 'Voting open');
          this.changed();
        }
        break;
      case 'voting': {
        const m = s.meeting!;
        if (!m.resolved && now >= m.votingEndsAt) this.resolveVotes(now);
        else if (m.resolved && now >= m.resolved.revealEndsAt) this.beginEjection(now);
        break;
      }
      case 'ejection':
        if (s.ejection && now >= s.ejection.endsAt) this.finishEjection(now);
        break;
    }
  }
}

export { SABOTAGE_ROOM };

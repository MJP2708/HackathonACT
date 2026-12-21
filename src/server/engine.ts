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
  receivesSabotageAlerts,
  type StationDef,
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
  /** Has tapped the role booth this game. */
  roleChecked: boolean;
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
  /** Last pass tap per station (sabotage panels, vote box). Never projected to the TV. */
  taps: Record<string, { playerId: string | null; at: number }>;
}

export type Result = { ok: true } | { ok: false; error: string };
const OK: Result = { ok: true };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

export interface StationOut {
  stationId: string | '*';
  msg: ServerToStation;
}

const ROOM_SHORT: Record<RoomId, string> = {
  electrical: 'ELEC',
  medbay: 'MED',
  communication: 'COMM',
  admin: 'ADMN',
  engine: 'ENG',
  reactor: 'REAC',
  cafeteria: 'CAFE',
};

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
      taps: {},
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

  private log(now: number, type: string, text: string, data: Record<string, unknown> = {}, secret = false) {
    const entry: LogEntry = { seq: ++this.logSeq, at: now, type, text, data: { gameId: this.s.gameId, ...data } };
    if (secret) entry.secret = true;
    this.logBuf.push(entry);
  }

  private screen(stationId: string, kind: 'role' | 'voted' | 'info' | 'error', text: string, role?: Role) {
    const msg: ServerToStation = { type: 'screen', kind, text: text.slice(0, 200), ms: kind === 'role' ? 8000 : 3500 };
    if (role) msg.role = role;
    this.outBuf.push({ stationId, msg });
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
    // Locked only by phase: a cooldown or an active sabotage must not show on the panel.
    if (def.kind === 'sabotagePanel') return phase !== 'playing';
    if (def.kind === 'roleBooth') return phase !== 'roleReveal' && phase !== 'playing' && phase !== 'lobby';
    if (def.kind === 'voteBox') return phase !== 'voting' || !this.s.meeting || this.s.meeting.resolved !== null;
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
      roleChecked: false,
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
      p.roleChecked = false;
      const picks = this.shuffle([...TASK_IDS]).slice(0, Math.min(tasksPerPlayer, TASK_IDS.length));
      p.tasks = picks.map((id) => ({ id, done: false, fake: p.role === 'impostor', pct: 0 }));
    }
    this.s.gameId = uuid(this.rng);
    this.s.result = null;
    this.s.meeting = null;
    this.s.ejection = null;
    this.s.sabotage = null;
    this.s.meetingCount = 0;
    this.s.taps = {};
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
      p.roleChecked = false;
    }
    this.s.taps = {};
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

  markDead(id: string, now: number, by: 'admin' | 'self', killerId?: string): Result {
    const p = this.player(id);
    if (!p) return fail('no-such-player');
    const killer = killerId ? this.player(killerId) : undefined;
    if (killerId && (!killer || killer === p)) return fail('no-such-killer');
    if (!['playing', 'meeting', 'voting'].includes(this.s.phase)) return fail('not-playing');
    if (!p.alive) return fail('already-dead');
    if (by === 'self' && p.role === 'impostor') return fail('impostors-cannot-die');
    if (by === 'self' && this.s.phase !== 'playing') return fail('not-playing');
    p.alive = false;
    p.diedAt = now;
    // Votes from a player who dies mid-meeting no longer count.
    if (this.s.meeting && !this.s.meeting.resolved) delete this.s.meeting.votes[p.id];
    if (killer) this.log(now, 'kill', `${p.name} was killed by ${killer.name}`, { playerId: id, killerId: killer.id, by }, true);
    else this.log(now, 'death', `${p.name} is dead (marked by ${by === 'admin' ? 'GM' : 'player'})`, { playerId: id, by });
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

  /** GM stops a meeting: no vote result, no ejection, straight back to playing. */
  endMeeting(now: number): Result {
    if (this.s.phase !== 'meeting' && this.s.phase !== 'voting') return fail('no-meeting');
    this.log(now, 'meetingStopped', `Meeting ${this.s.meeting?.no ?? ''} stopped by GM (no vote)`, { meetingNo: this.s.meeting?.no });
    this.s.meeting = null;
    this.returnToPlay(now);
    return OK;
  }

  private returnToPlay(now: number) {
    this.setPhase('playing', now);
    this.s.taps = {};
    this.s.sabotageReadyAt = now + this.s.settings.sabotageCooldownSec * 1000;
    this.s.emergencyReadyAt = now + this.s.settings.emergencyCooldownSec * 1000;
    this.log(now, 'phase', 'Back to playing');
    this.changed();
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
    const previous = m.votes[voterId];
    if (previous !== undefined && !this.s.settings.allowVoteChange) return fail('already-voted');
    if (target !== 'skip') {
      const t = this.player(target);
      if (!t) return fail('no-such-target');
      if (!t.alive) return fail('target-dead');
    }
    m.votes[voterId] = target;
    const tName = target === 'skip' ? 'skip' : this.name(target);
    this.log(now, previous === undefined ? 'vote' : 'voteChanged', `${voter.name} ${previous === undefined ? 'voted' : 'changed vote'}: ${tName}`, { voterId, target, meetingNo: m.no }, true);
    this.changed();
    this.maybeResolveEarly(now);
    return OK;
  }

  /** Grace period after the last vote when votes may still change. */
  static readonly VOTE_CHANGE_GRACE_MS = 5000;

  private maybeResolveEarly(now: number) {
    const m = this.s.meeting;
    if (!m || m.resolved || this.s.phase !== 'voting') return;
    const alive = this.s.players.filter((p) => p.alive);
    if (!alive.every((p) => m.votes[p.id] !== undefined)) return;
    if (!this.s.settings.allowVoteChange) return this.resolveVotes(now);
    // Votes can still change: give everyone a few seconds before closing.
    const close = now + GameEngine.VOTE_CHANGE_GRACE_MS;
    if (close < m.votingEndsAt) {
      m.votingEndsAt = close;
      this.changed();
    }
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
    if (this.checkWin(now)) return;
    this.returnToPlay(now);
  }

  // ---------- sabotage ----------

  triggerSabotage(kind: SabotageKind, by: string, now: number): Result {
    if (this.s.phase !== 'playing') return fail('not-playing');
    if (this.s.sabotage) return fail('sabotage-active');
    if (by !== 'admin') {
      const p = this.player(by);
      if (!p || p.role !== 'impostor') return fail('not-impostor');
      if (!p.alive) return fail('dead');
      if (now < this.s.sabotageReadyAt) return fail('sabotage-cooldown');
    }
    const critical = CRITICAL_SABOTAGES.includes(kind);
    const deadline = critical ? now + this.s.settings.criticalSabotageSec * 1000 : null;
    const code = kind === 'oxygen' ? String(Math.floor(this.rng() * 90000) + 10000) : null;
    this.s.sabotage = { kind, startedAt: now, deadline, triggeredBy: by, code, handsAt: { a: 0, b: 0 } };
    const deadlineMs = deadline ? deadline - now : 0;
    for (const d of STATIONS) {
      if (!receivesSabotageAlerts(d)) continue;
      const msg: ServerToStation = { type: 'sabotageActive', kind, deadlineMs };
      if (kind === 'oxygen' && d.sabotage === 'oxygen') msg.code = code!;
      this.outBuf.push({ stationId: d.id, msg });
      if (d.sabotage === kind) this.led(d.id, 'alarm', 'sabotage');
    }
    this.log(now, 'sabotage', `${SABOTAGE_LABEL[kind]} sabotaged by ${this.name(by)}`, { kind, by, deadline, code }, true);
    this.changed();
    return OK;
  }

  private broadcastSabotageClear() {
    const kind = this.s.sabotage?.kind;
    for (const d of STATIONS) {
      if (!receivesSabotageAlerts(d)) continue;
      this.outBuf.push({ stationId: d.id, msg: { type: 'sabotageActive', kind: 'none', deadlineMs: 0 } });
      if (d.sabotage === kind) this.led(d.id, 'idle', 'fixed');
    }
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
          this.log(now, 'fakeTask', `${p.name} faked ${TASKS[task.id].name}`, { playerId: p.id, taskId: task.id }, true);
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
      case 'tap':
        if (def.kind === 'roleBooth') return this.boothTap(def, msg.uid, now);
        if (def.kind === 'sabotagePanel') return this.panelTap(def, msg.uid, now);
        if (def.kind === 'voteBox') return this.voteBoxTap(def, msg.uid, now);
        return this.stationError(stationId, 'wrong-station');
      case 'press':
        if (def.kind !== 'sabotagePanel') return this.stationError(stationId, 'wrong-station');
        return this.panelPress(def, msg.kind, now);
      case 'vote':
        if (def.kind !== 'voteBox') return this.stationError(stationId, 'wrong-station');
        return this.voteBoxVote(def, msg.target, now);
    }
  }

  // ---------- role booth ----------

  /** The text a player sees on the role booth screen. Only ever sent to the booth. */
  roleScreenText(p: PlayerState): string {
    const head = `${p.name.toUpperCase()}: ${p.role === 'impostor' ? 'IMPOSTOR' : 'CREWMATE'}${p.alive ? '' : ' (GHOST)'}`;
    const lines = [head];
    if (p.role === 'impostor') {
      const others = this.s.players.filter((o) => o.role === 'impostor' && o !== p).map((o) => o.name);
      if (others.length) lines.push(`Partner: ${others.join(', ')}`);
      lines.push('Fake tasks:');
    } else lines.push('Tasks:');
    for (const t of p.tasks) lines.push(`[${t.done ? 'x' : ' '}] ${TASKS[t.id].name} (${ROOM_SHORT[TASKS[t.id].room]})`);
    return lines.join('\n');
  }

  private boothTap(def: StationDef, uid: string, now: number): Result {
    const p = this.resolvePlayer(uid);
    if (!p) {
      this.screen(def.id, 'error', 'Unknown pass.\nSee the Game Master.');
      return this.unknownPass(def.id, uid, now);
    }
    const phase = this.s.phase;
    if (phase === 'lobby' || !p.role) {
      this.screen(def.id, 'info', `${p.name.toUpperCase()}\nPass registered.\nCome back when the\ngame starts.`);
      this.led(def.id, 'success', 'registered');
      return OK;
    }
    if (phase !== 'roleReveal' && phase !== 'playing') {
      this.screen(def.id, 'info', 'Booth closed\nright now.');
      this.led(def.id, 'locked', 'closed');
      return fail('booth-closed');
    }
    this.screen(def.id, 'role', this.roleScreenText(p), p.role);
    this.led(def.id, 'success', 'role-shown');
    if (!p.roleChecked) {
      p.roleChecked = true;
      this.log(now, 'roleViewed', `${p.name} checked their role at the booth`, { playerId: p.id });
      // Everyone has seen their role: start a few seconds later instead of waiting out the timer.
      if (phase === 'roleReveal' && this.s.players.every((o) => o.roleChecked) && this.s.roleRevealEndsAt !== null) {
        this.s.roleRevealEndsAt = Math.min(this.s.roleRevealEndsAt, now + 5000);
      }
      this.changed();
    }
    return OK;
  }

  // ---------- sabotage panels ----------
  // Every tap and every press gets exactly the same reply (one ledState + ok ack), whether or
  // not it did anything, so nobody can test the panel to find the Impostor.

  private panelTap(def: StationDef, uid: string, now: number): Result {
    const p = this.resolvePlayer(uid);
    if (!p) this.log(now, 'unknownPass', `Unknown pass ${normalizeUid(uid)} tapped at ${def.id}`, { uid: normalizeUid(uid), stationId: def.id });
    this.s.taps[def.id] = { playerId: p?.id ?? null, at: now };
    this.led(def.id, 'progress', 'armed');
    return OK;
  }

  private panelPress(def: StationDef, kind: SabotageKind, now: number): Result {
    const tap = this.s.taps[def.id];
    delete this.s.taps[def.id];
    const p = tap && now - tap.at <= this.s.settings.tapWindowSec * 1000 ? this.player(tap.playerId) : undefined;
    let reason: string | null = null;
    if (!tap || now - tap.at > this.s.settings.tapWindowSec * 1000) reason = 'no recent tap';
    else if (!p) reason = 'unknown pass';
    else if (!p.alive) reason = 'dead';
    else if (p.role !== 'impostor') reason = 'not the Impostor';
    else if (this.s.phase !== 'playing') reason = 'not playing';
    else if (this.s.sabotage) reason = 'sabotage already active';
    else if (now < this.s.sabotageReadyAt) reason = `cooldown ${Math.ceil((this.s.sabotageReadyAt - now) / 1000)}s`;
    const who = p ? p.name : 'nobody';
    if (reason === null) {
      const r = this.triggerSabotage(kind, p!.id, now);
      if (!r.ok) reason = r.error;
    }
    this.log(
      now,
      'sabotagePress',
      `${def.id}: ${who} pressed ${SABOTAGE_LABEL[kind]}: ${reason === null ? 'ACCEPTED' : `ignored (${reason})`}`,
      { stationId: def.id, playerId: p?.id ?? null, kind, accepted: reason === null, reason },
      true,
    );
    this.led(def.id, 'success', 'pressed');
    return OK;
  }

  // ---------- vote box ----------

  private voteBoxTap(def: StationDef, uid: string, now: number): Result {
    const p = this.resolvePlayer(uid);
    if (!p) {
      this.screen(def.id, 'error', 'Unknown pass.\nSee the Game Master.');
      return this.unknownPass(def.id, uid, now);
    }
    const m = this.s.meeting;
    if (this.s.phase !== 'voting' || !m || m.resolved) {
      this.screen(def.id, 'info', 'Voting is closed.');
      return this.stationError(def.id, 'not-voting', 'locked');
    }
    if (!p.alive) {
      this.screen(def.id, 'error', `${p.name.toUpperCase()}\nGhosts can't vote.`);
      return this.stationError(def.id, 'dead-cannot-vote');
    }
    const voted = m.votes[p.id] !== undefined;
    if (voted && !this.s.settings.allowVoteChange) {
      this.screen(def.id, 'info', `${p.name.toUpperCase()}\nYou already voted.`);
      return this.stationError(def.id, 'already-voted');
    }
    this.s.taps[def.id] = { playerId: p.id, at: now };
    this.screen(def.id, 'info', `${p.name.toUpperCase()}\n${voted ? 'Press to change\nyour vote' : 'Press a colour\nor SKIP'}`);
    this.led(def.id, 'progress', 'ready');
    return OK;
  }

  private voteBoxVote(def: StationDef, seat: number | 'skip', now: number): Result {
    const tap = this.s.taps[def.id];
    const voter = tap && now - tap.at <= this.s.settings.tapWindowSec * 1000 ? this.player(tap.playerId) : undefined;
    if (!voter) {
      delete this.s.taps[def.id];
      this.screen(def.id, 'error', 'Tap your pass\nfirst.');
      return this.stationError(def.id, 'tap-first');
    }
    let target: VoteTarget = 'skip';
    if (seat !== 'skip') {
      const t = this.s.players.find((p) => p.color === seat);
      if (!t) {
        this.screen(def.id, 'error', 'Nobody in that\nseat. Try again.');
        return this.stationError(def.id, 'no-such-seat');
      }
      target = t.id;
    }
    const r = this.vote(voter.id, target, now);
    if (!r.ok) {
      const text: Record<string, string> = {
        'target-dead': "That player is out.\nTry again.",
        'already-voted': 'You already voted.',
        'dead-cannot-vote': "Ghosts can't vote.",
        'not-voting': 'Voting is closed.',
      };
      this.screen(def.id, 'error', text[r.error] ?? 'Vote not counted.');
      if (r.error !== 'target-dead') delete this.s.taps[def.id];
      return this.stationError(def.id, r.error);
    }
    delete this.s.taps[def.id];
    // Never echo the choice.
    this.screen(def.id, 'voted', `VOTE RECORDED\nThanks, ${voter.name}.`);
    this.led(def.id, 'success', 'voted');
    return OK;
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

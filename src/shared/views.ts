// View types: what each client channel receives. The TV view is a filtered projection
// and must never carry roles, task assignments, UIDs or who triggered a sabotage.
import { z } from 'zod';
import type { RoomId, SabotageKind, TaskId } from './constants';
import { SABOTAGE_KINDS } from './constants';

export type Phase = 'lobby' | 'roleReveal' | 'playing' | 'meeting' | 'voting' | 'ejection' | 'gameOver';
export type Role = 'crew' | 'impostor';
export type Winner = 'crew' | 'impostor';
export type WinReason = 'tasks' | 'ejected' | 'outnumbered' | 'reactor' | 'oxygen' | 'admin';

export const SettingsSchema = z.object({
  tasksPerPlayer: z.number().int().min(1).max(6),
  impostorCount: z.number().int().min(1).max(3),
  roleRevealSec: z.number().min(2).max(300),
  meetingSplashSec: z.number().min(1).max(10),
  discussionSec: z.number().min(0).max(600),
  votingSec: z.number().min(5).max(600),
  ejectionSec: z.number().min(4).max(30),
  sabotageCooldownSec: z.number().min(0).max(600),
  criticalSabotageSec: z.number().min(10).max(600),
  emergencyCooldownSec: z.number().min(0).max(600),
  confirmEjects: z.boolean(),
  anonymousVotes: z.boolean(),
  /** Seconds a pass tap stays valid at a sabotage panel or the vote box. */
  tapWindowSec: z.number().min(2).max(60),
  /** Players may re-vote at the vote box until voting ends. */
  allowVoteChange: z.boolean(),
  /** Dev fallback: allow /play phone clients and /api/join. Off on event day. */
  phoneClients: z.boolean(),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  tasksPerPlayer: 3,
  impostorCount: 1,
  roleRevealSec: 90,
  meetingSplashSec: 3.5,
  discussionSec: 45,
  votingSec: 60,
  ejectionSec: 10,
  sabotageCooldownSec: 45,
  criticalSabotageSec: 60,
  emergencyCooldownSec: 20,
  confirmEjects: true,
  anonymousVotes: false,
  tapWindowSec: 10,
  allowVoteChange: false,
  phoneClients: false,
};

export interface AudioSettings {
  muted: boolean;
  /** 0..1 */
  volume: number;
}

/** Public player info: safe for the TV. `alive` is false only once the death is public. */
export interface PublicPlayer {
  id: string;
  name: string;
  color: number;
  alive: boolean;
}

export interface PublicSabotage {
  kind: SabotageKind;
  room: RoomId;
  startedAt: number;
  /** Server epoch ms when the Impostor wins, or null for non-critical sabotages. */
  deadline: number | null;
  /** Reactor only: which hands are currently held. */
  hands: { a: boolean; b: boolean } | null;
}

export type VoteTarget = string | 'skip';

export interface PublicVote {
  voterId: string;
  target: VoteTarget;
}

export interface PublicMeeting {
  no: number;
  reason: 'emergency' | 'body';
  callerId: string | null;
  bodyIds: string[];
  splashEndsAt: number;
  discussionEndsAt: number;
  votingEndsAt: number;
  /** Who has voted (never for whom) until the reveal. */
  votedIds: string[];
  reveal: {
    /** Empty when anonymous votes are on; then use `tally`. */
    votes: PublicVote[];
    tally: Record<string, number>;
    endsAt: number;
  } | null;
}

export interface PublicEjection {
  playerId: string | null;
  outcome: 'ejected' | 'tie' | 'skip';
  /** Only present when confirm-ejects is on. */
  wasImpostor: boolean | null;
  remainingImpostors: number | null;
  endsAt: number;
}

export interface PublicResult {
  winner: Winner;
  reason: WinReason;
  /** Roles of everyone, revealed only once the game is over. */
  roles: Record<string, Role>;
}

export interface StationPublic {
  online: boolean;
}

export interface PublicSettings {
  tasksPerPlayer: number;
  impostorCount: number;
  discussionSec: number;
  votingSec: number;
  confirmEjects: boolean;
  anonymousVotes: boolean;
}

export interface TvView {
  phase: Phase;
  players: PublicPlayer[];
  /** Players who have tapped the role booth this game (never what they saw). */
  roleChecked: string[];
  aliveCount: number;
  /** null while Comms is sabotaged (the TV shows static instead). */
  progress: { done: number; total: number } | null;
  stations: Record<string, StationPublic>;
  /** Increments each time a task completes in a room (drives the room flash). */
  roomFlash: Record<RoomId, number>;
  roleRevealEndsAt: number | null;
  /** When the emergency button unlocks (public: the button LED shows it too). */
  emergencyReadyAt: number;
  sabotage: PublicSabotage | null;
  meeting: PublicMeeting | null;
  ejection: PublicEjection | null;
  result: PublicResult | null;
  settings: PublicSettings;
  audio: AudioSettings;
}

export interface MyTask {
  id: TaskId;
  name: string;
  room: RoomId;
  done: boolean;
  /** Impostor fake tasks. */
  fake: boolean;
}

export interface PlayerView {
  phase: Phase;
  code: string;
  me: {
    id: string;
    name: string;
    color: number;
    alive: boolean;
    role: Role | null;
    tasks: MyTask[];
    votedFor: VoteTarget | null;
    canVote: boolean;
  };
  /** Impostors only: the other impostors. */
  fellowImpostors: string[];
  /** Impostors only. */
  sabotageControl: { readyAt: number; canTrigger: boolean } | null;
  players: PublicPlayer[];
  progress: { done: number; total: number } | null;
  sabotage: PublicSabotage | null;
  meeting: PublicMeeting | null;
  ejection: PublicEjection | null;
  result: PublicResult | null;
  roleRevealEndsAt: number | null;
}

export interface AdminPlayer {
  id: string;
  name: string;
  color: number;
  uid: string | null;
  role: Role | null;
  alive: boolean;
  deathPublic: boolean;
  connected: boolean;
  tasks: { id: TaskId; done: boolean; fake: boolean }[];
  votedFor: VoteTarget | null;
}

export interface AdminStation {
  id: string;
  online: boolean;
  via: 'ws' | 'http' | null;
  lastSeen: number | null;
  fw: string | null;
  lastSeq: number | null;
  kicked: boolean;
  locked: boolean;
  rssi: number | null;
  messages: number;
}

export interface AdminView {
  phase: Phase;
  gameId: string | null;
  code: string;
  joinUrl: string;
  players: AdminPlayer[];
  progress: { done: number; total: number };
  stations: Record<string, AdminStation>;
  sabotage: (PublicSabotage & { triggeredBy: string; code: string | null }) | null;
  sabotageReadyAt: number;
  emergencyReadyAt: number;
  meeting: PublicMeeting | null;
  /** Admin sees live votes. */
  liveVotes: Record<string, VoteTarget>;
  ejection: PublicEjection | null;
  result: (PublicResult & { at: number }) | null;
  roleRevealEndsAt: number | null;
  roleChecked: string[];
  settings: Settings;
  audio: AudioSettings;
  persistence: PersistenceStatus;
  clients: { tv: number; admin: number; players: number; stations: number };
}

export interface PersistenceStatus {
  enabled: boolean;
  queued: number;
  dropped: number;
  lastError: string | null;
  lastFlushAt: number | null;
  written: number;
}

export interface LogEntry {
  seq: number;
  at: number;
  type: string;
  /** Human-readable line for the admin log. */
  text: string;
  data: Record<string, unknown>;
  /** Reveals roles or votes: the admin page hides the text unless "Show secrets" is on. */
  secret?: boolean;
}

// ---- Browser client <-> server messages (over /ws) ----

export const PlayerAction = z.discriminatedUnion('a', [
  z.object({ a: z.literal('vote'), target: z.string().min(1) }),
  z.object({ a: z.literal('sabotage'), kind: z.enum(SABOTAGE_KINDS) }),
  z.object({ a: z.literal('iDied') }),
]);
export type PlayerAction = z.infer<typeof PlayerAction>;

export const AdminAction = z.discriminatedUnion('a', [
  z.object({ a: z.literal('addPlayer'), name: z.string().min(1).max(16), uid: z.string().max(40).optional() }),
  z.object({
    a: z.literal('updatePlayer'),
    id: z.string(),
    name: z.string().min(1).max(16).optional(),
    uid: z.string().max(40).nullable().optional(),
    color: z.number().int().min(0).max(11).optional(),
  }),
  z.object({ a: z.literal('removePlayer'), id: z.string() }),
  z.object({ a: z.literal('settings'), patch: SettingsSchema.partial() }),
  z.object({ a: z.literal('start') }),
  z.object({ a: z.literal('reset') }),
  z.object({ a: z.literal('newCode') }),
  z.object({ a: z.literal('forceMeeting') }),
  z.object({ a: z.literal('advance') }),
  z.object({ a: z.literal('markDead'), id: z.string(), killerId: z.string().optional() }),
  z.object({ a: z.literal('endMeeting') }),
  z.object({ a: z.literal('revive'), id: z.string() }),
  z.object({ a: z.literal('sabotage'), kind: z.enum(SABOTAGE_KINDS) }),
  z.object({ a: z.literal('clearSabotage') }),
  z.object({ a: z.literal('kickStation'), id: z.string() }),
  z.object({ a: z.literal('unkickStation'), id: z.string() }),
  z.object({ a: z.literal('audio'), muted: z.boolean().optional(), volume: z.number().min(0).max(1).optional() }),
  z.object({ a: z.literal('actAs'), playerId: z.string(), action: PlayerAction }),
  z.object({ a: z.literal('endGame'), winner: z.enum(['crew', 'impostor']) }),
]);
export type AdminAction = z.infer<typeof AdminAction>;

export const ClientMessage = z.discriminatedUnion('t', [
  z.object({ t: z.literal('ping'), ts: z.number() }),
  z.object({ t: z.literal('resync') }),
  z.object({ t: z.literal('admin'), id: z.number().optional(), action: AdminAction }),
  z.object({ t: z.literal('player'), id: z.number().optional(), action: PlayerAction }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

export interface PatchOp {
  /** Path into the view. */
  p: (string | number)[];
  /** New value (absent when deleting). */
  v?: unknown;
  /** 1 = delete this key. */
  x?: 1;
}

export type ServerMessage =
  | { t: 'hello'; channel: string; serverNow: number; playerId?: string }
  | { t: 'snapshot'; seq: number; view: unknown; serverNow: number }
  | { t: 'patch'; seq: number; ops: PatchOp[] }
  | { t: 'pong'; ts: number; serverNow: number }
  | { t: 'result'; id?: number; ok: boolean; error?: string }
  | { t: 'log'; entries: LogEntry[]; reset?: boolean }
  | { t: 'bye'; reason: string };

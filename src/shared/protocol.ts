// The station <-> server message contract. Used by the server, the simulator and docs/PROTOCOL.md.
// Keep messages tiny: an ESP32 builds these with snprintf.
import { z } from 'zod';
import { PLAYER_COLORS, SABOTAGE_KINDS, STATION_IDS, ROOMS, TASK_IDS } from './constants';

/** Optional envelope fields on every station -> server message (for idempotency + ordering). */
const envelope = {
  /** Unique per event (e.g. "<stationId>-<boot>-<seq>"). Resending the same eventId is a no-op. */
  eventId: z.string().min(1).max(64).optional(),
  /** Monotonic per station since boot. Diagnostic only; dedupe is by eventId. */
  seq: z.number().int().nonnegative().optional(),
};

const stationId = z.string().min(1).max(40);
/** RFID pass UID as read from the card (hex, any case, separators ignored) or an internal player id. */
const playerRef = z.string().min(1).max(40);

export const StationHello = z.object({
  type: z.literal('hello'),
  stationId,
  room: z.enum(ROOMS),
  fw: z.string().max(32),
  ...envelope,
});
export const StationTaskProgress = z.object({
  type: z.literal('taskProgress'),
  stationId,
  playerId: playerRef,
  pct: z.number().min(0).max(100),
  ...envelope,
});
export const StationTaskComplete = z.object({
  type: z.literal('taskComplete'),
  stationId,
  playerId: playerRef,
  taskId: z.enum(TASK_IDS),
  ...envelope,
});
export const StationSabotageFixed = z.object({
  type: z.literal('sabotageFixed'),
  stationId,
  kind: z.enum(SABOTAGE_KINDS),
  ...envelope,
});
export const StationEmergencyButton = z.object({
  type: z.literal('emergencyButton'),
  stationId,
  /** Optional: pass UID of whoever pressed it, if the button station has a reader. */
  playerId: playerRef.optional(),
  ...envelope,
});
export const StationReportBody = z.object({
  type: z.literal('reportBody'),
  stationId,
  /** The reporter's pass UID (the person who found the body). */
  playerId: playerRef,
  ...envelope,
});
/** Role booth, sabotage panel, vote box: "this pass is now at the station". */
export const StationTap = z.object({
  type: z.literal('tap'),
  stationId,
  uid: playerRef,
  ...envelope,
});
/** Sabotage panel button. Valid only within the tap window after a tap by an alive Impostor. */
export const StationPress = z.object({
  type: z.literal('press'),
  stationId,
  kind: z.enum(SABOTAGE_KINDS),
  ...envelope,
});
/** Vote box button: a seat colour index (0-11, see PLAYER_COLORS) or "skip". */
export const StationVote = z.object({
  type: z.literal('vote'),
  stationId,
  target: z.union([z.number().int().min(0).max(PLAYER_COLORS.length - 1), z.literal('skip')]),
  ...envelope,
});
export const StationHeartbeat = z.object({
  type: z.literal('heartbeat'),
  /** Optional over WebSocket (the socket already knows its station); required over HTTP. */
  stationId: stationId.optional(),
  uptimeMs: z.number().nonnegative().optional(),
  rssi: z.number().optional(),
  ...envelope,
});

export const StationToServer = z.discriminatedUnion('type', [
  StationHello,
  StationTaskProgress,
  StationTaskComplete,
  StationSabotageFixed,
  StationEmergencyButton,
  StationReportBody,
  StationTap,
  StationPress,
  StationVote,
  StationHeartbeat,
]);
export type StationToServer = z.infer<typeof StationToServer>;
export type StationMessageType = StationToServer['type'];

export const LED_PATTERNS = ['off', 'idle', 'success', 'error', 'alarm', 'progress', 'locked'] as const;
export type LedPattern = (typeof LED_PATTERNS)[number];

export const ServerLedState = z.object({
  type: z.literal('ledState'),
  pattern: z.enum(LED_PATTERNS),
  /** "#RRGGBB" */
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  /** Short machine-readable reason, e.g. "task-done", "not-your-task". */
  reason: z.string().max(32).optional(),
});
export const ServerSabotageActive = z.object({
  type: z.literal('sabotageActive'),
  kind: z.enum([...SABOTAGE_KINDS, 'none']),
  /** Milliseconds remaining until the sabotage wins the game, measured when sent. 0 = no deadline. */
  deadlineMs: z.number().int().nonnegative(),
  /** Oxygen only, sent only to the oxygen station: the code players must enter. */
  code: z.string().optional(),
});
export const ServerLocked = z.object({
  type: z.literal('locked'),
  locked: z.boolean(),
});
export const ServerAck = z.object({
  type: z.literal('ack'),
  eventId: z.string(),
  ok: z.boolean(),
  error: z.string().optional(),
  duplicate: z.boolean().optional(),
});

/**
 * Text for a station's small screen (role booth and vote box only), sent only to that station.
 * kind "role": the tapped player's role and task list. "voted": vote recorded (never says for whom).
 * "info" / "error": anything else.
 */
export const ServerScreen = z.object({
  type: z.literal('screen'),
  kind: z.enum(['role', 'voted', 'info', 'error']),
  /** Only with kind "role". */
  role: z.enum(['crew', 'impostor']).optional(),
  /** Plain ASCII, lines separated by "\n", at most ~6 lines of 21 characters. */
  text: z.string().max(200),
  /** How long to show it before clearing the screen. */
  ms: z.number().int().positive(),
});

export const ServerToStation = z.discriminatedUnion('type', [ServerLedState, ServerSabotageActive, ServerLocked, ServerAck, ServerScreen]);
export type ServerToStation = z.infer<typeof ServerToStation>;

export const LED_COLORS = {
  idle: '#1E90FF',
  success: '#00E050',
  error: '#FF2020',
  alarm: '#FF0000',
  progress: '#FFC000',
  locked: '#404040',
  off: '#000000',
} as const;

export function isKnownStation(id: string): boolean {
  return STATION_IDS.includes(id);
}

/** Example messages, used by docs and tests. */
export const STATION_EXAMPLES: StationToServer[] = [
  { type: 'hello', stationId: 'electrical-wiring', room: 'electrical', fw: '1.0.0' },
  { type: 'taskProgress', stationId: 'electrical-wiring', playerId: '04A1B2C3', pct: 50, eventId: 'ew-1-12', seq: 12 },
  { type: 'taskComplete', stationId: 'electrical-wiring', playerId: '04A1B2C3', taskId: 'fix-wiring', eventId: 'ew-1-13', seq: 13 },
  { type: 'sabotageFixed', stationId: 'electrical-lights', kind: 'lights', eventId: 'el-1-4', seq: 4 },
  { type: 'emergencyButton', stationId: 'cafeteria-button', eventId: 'cb-1-2', seq: 2 },
  { type: 'reportBody', stationId: 'cafeteria-button', playerId: '04A1B2C3', eventId: 'cb-1-3', seq: 3 },
  { type: 'tap', stationId: 'role-booth', uid: '04A1B2C3', eventId: 'rb-1-1', seq: 1 },
  { type: 'tap', stationId: 'electrical-sabotage', uid: '04A1B2C3', eventId: 'es-1-7', seq: 7 },
  { type: 'press', stationId: 'electrical-sabotage', kind: 'lights', eventId: 'es-1-8', seq: 8 },
  { type: 'tap', stationId: 'vote-box', uid: '04A1B2C3', eventId: 'vb-1-3', seq: 3 },
  { type: 'vote', stationId: 'vote-box', target: 2, eventId: 'vb-1-4', seq: 4 },
  { type: 'vote', stationId: 'vote-box', target: 'skip', eventId: 'vb-1-5', seq: 5 },
  { type: 'heartbeat', uptimeMs: 123456, rssi: -58 },
];

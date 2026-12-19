// The station <-> server message contract. Used by the server, the simulator and docs/PROTOCOL.md.
// Keep messages tiny: an ESP32 builds these with snprintf.
import { z } from 'zod';
import { SABOTAGE_KINDS, STATION_IDS, ROOMS, TASK_IDS } from './constants';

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

export const ServerToStation = z.discriminatedUnion('type', [ServerLedState, ServerSabotageActive, ServerLocked, ServerAck]);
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
  { type: 'heartbeat', uptimeMs: 123456, rssi: -58 },
];

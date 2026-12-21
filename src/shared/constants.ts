// Static game data shared by server, clients, simulator and docs.

export const ROOMS = ['electrical', 'medbay', 'communication', 'admin', 'engine', 'reactor', 'cafeteria'] as const;
export type RoomId = (typeof ROOMS)[number];

export const ROOM_NAMES: Record<RoomId, string> = {
  electrical: 'Electrical',
  medbay: 'Medbay',
  communication: 'Communication',
  admin: 'Admin',
  engine: 'Engine',
  reactor: 'Reactor',
  cafeteria: 'Cafeteria',
};

export const SABOTAGE_KINDS = ['lights', 'comms', 'oxygen', 'reactor'] as const;
export type SabotageKind = (typeof SABOTAGE_KINDS)[number];
export const CRITICAL_SABOTAGES: readonly SabotageKind[] = ['oxygen', 'reactor'];

export const SABOTAGE_ROOM: Record<SabotageKind, RoomId> = {
  lights: 'electrical',
  comms: 'communication',
  oxygen: 'admin',
  reactor: 'reactor',
};

export const SABOTAGE_LABEL: Record<SabotageKind, string> = {
  lights: 'Lights',
  comms: 'Comms',
  oxygen: 'Oxygen',
  reactor: 'Reactor',
};

export const TASK_IDS = ['fix-wiring', 'scan', 'align-dish', 'upload-data', 'refuel', 'calibrate'] as const;
export type TaskId = (typeof TASK_IDS)[number];

export interface TaskDef {
  id: TaskId;
  name: string;
  room: RoomId;
  stationId: string;
}

export const TASKS: Record<TaskId, TaskDef> = {
  'fix-wiring': { id: 'fix-wiring', name: 'Fix Wiring', room: 'electrical', stationId: 'electrical-wiring' },
  scan: { id: 'scan', name: 'Scan', room: 'medbay', stationId: 'medbay-scan' },
  'align-dish': { id: 'align-dish', name: 'Align Dish', room: 'communication', stationId: 'comms-dish' },
  'upload-data': { id: 'upload-data', name: 'Upload Data', room: 'admin', stationId: 'admin-upload' },
  refuel: { id: 'refuel', name: 'Refuel', room: 'engine', stationId: 'engine-refuel' },
  calibrate: { id: 'calibrate', name: 'Calibrate', room: 'reactor', stationId: 'reactor-calibrate' },
};

/**
 * task: a crew task. sabotage: where a sabotage is fixed. emergency: the cafeteria button.
 * roleBooth: tap a pass to see your role on a small screen. sabotagePanel: Impostor-only
 * buttons (everyone may press them; only valid presses do anything). voteBox: tap + colour button.
 */
export type StationKind = 'task' | 'sabotage' | 'emergency' | 'roleBooth' | 'sabotagePanel' | 'voteBox';

export interface StationDef {
  id: string;
  room: RoomId;
  kind: StationKind;
  label: string;
  taskId?: TaskId;
  sabotage?: SabotageKind;
}

export const STATIONS: StationDef[] = [
  { id: 'electrical-wiring', room: 'electrical', kind: 'task', taskId: 'fix-wiring', label: 'Fix Wiring' },
  { id: 'electrical-lights', room: 'electrical', kind: 'sabotage', sabotage: 'lights', label: 'Lights Panel' },
  { id: 'medbay-scan', room: 'medbay', kind: 'task', taskId: 'scan', label: 'Scan' },
  { id: 'comms-dish', room: 'communication', kind: 'task', taskId: 'align-dish', label: 'Align Dish' },
  { id: 'comms-panel', room: 'communication', kind: 'sabotage', sabotage: 'comms', label: 'Comms Panel' },
  { id: 'admin-upload', room: 'admin', kind: 'task', taskId: 'upload-data', label: 'Upload Data' },
  { id: 'admin-oxygen', room: 'admin', kind: 'sabotage', sabotage: 'oxygen', label: 'Oxygen Keypad' },
  { id: 'engine-refuel', room: 'engine', kind: 'task', taskId: 'refuel', label: 'Refuel' },
  { id: 'reactor-calibrate', room: 'reactor', kind: 'task', taskId: 'calibrate', label: 'Calibrate' },
  { id: 'reactor-hand-a', room: 'reactor', kind: 'sabotage', sabotage: 'reactor', label: 'Reactor Hand A' },
  { id: 'reactor-hand-b', room: 'reactor', kind: 'sabotage', sabotage: 'reactor', label: 'Reactor Hand B' },
  { id: 'cafeteria-button', room: 'cafeteria', kind: 'emergency', label: 'Emergency Button' },
  { id: 'role-booth', room: 'cafeteria', kind: 'roleBooth', label: 'Role Booth' },
  { id: 'vote-box', room: 'cafeteria', kind: 'voteBox', label: 'Vote Box' },
  { id: 'electrical-sabotage', room: 'electrical', kind: 'sabotagePanel', label: 'Sabotage Panel' },
  { id: 'comms-sabotage', room: 'communication', kind: 'sabotagePanel', label: 'Sabotage Panel' },
  { id: 'admin-sabotage', room: 'admin', kind: 'sabotagePanel', label: 'Sabotage Panel' },
  { id: 'reactor-sabotage', room: 'reactor', kind: 'sabotagePanel', label: 'Sabotage Panel' },
];

/** Stations that show sabotage alarms. Role booth, vote box and sabotage panels never get them. */
export function receivesSabotageAlerts(def: StationDef): boolean {
  return def.kind === 'task' || def.kind === 'sabotage' || def.kind === 'emergency';
}

export const STATION_BY_ID: Record<string, StationDef> = Object.fromEntries(STATIONS.map((s) => [s.id, s]));
export const STATION_IDS = STATIONS.map((s) => s.id);

/** Two reactor hands must both report "held" within this window to fix the reactor. */
export const REACTOR_HOLD_WINDOW_MS = 1000;
/** A station is considered offline after this long without any message. */
export const STATION_TIMEOUT_MS = 12_000;
export const HEARTBEAT_MS = 5_000;

export interface PlayerColor {
  id: string;
  name: string;
  body: string;
  shade: string;
}

/**
 * 12 player colours. The order is the assignment order and the voting-grid order
 * (2 columns), arranged so that colours commonly confused under red-green or
 * blue-yellow colour blindness never sit next to each other, horizontally or vertically.
 * Groups: [red, green, brown] [yellow, orange, lime] [blue, purple] [white, cyan, pink] [charcoal]
 */
export const PLAYER_COLORS: PlayerColor[] = [
  { id: 'red', name: 'Red', body: '#E8322E', shade: '#9C1A1A' },
  { id: 'yellow', name: 'Yellow', body: '#FFD23F', shade: '#B8901A' },
  { id: 'blue', name: 'Blue', body: '#2F5DE0', shade: '#1A3591' },
  { id: 'white', name: 'White', body: '#F2F4F7', shade: '#A9B0BC' },
  { id: 'green', name: 'Green', body: '#1F9D4C', shade: '#0F5E2B' },
  { id: 'orange', name: 'Orange', body: '#FF8A1F', shade: '#B4560A' },
  { id: 'purple', name: 'Purple', body: '#8B3FD9', shade: '#55208F' },
  { id: 'cyan', name: 'Cyan', body: '#3EE6E0', shade: '#1F9A96' },
  { id: 'brown', name: 'Brown', body: '#8A5A2B', shade: '#57361A' },
  { id: 'lime', name: 'Lime', body: '#A6F04A', shade: '#6AA320' },
  { id: 'charcoal', name: 'Charcoal', body: '#454A57', shade: '#24272F' },
  { id: 'pink', name: 'Pink', body: '#FF7EC7', shade: '#C2468C' },
];

export const MAX_PLAYERS = PLAYER_COLORS.length;
export const LOBBY_SLOTS = 8;

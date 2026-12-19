// Generates docs/PROTOCOL.md from the shared zod schemas + station list.
// Run: pnpm docs:protocol
import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { HEARTBEAT_MS, REACTOR_HOLD_WINDOW_MS, ROOM_NAMES, STATIONS, STATION_TIMEOUT_MS, TASKS } from '../src/shared/constants';
import { LED_COLORS, ServerToStation, STATION_EXAMPLES, StationToServer } from '../src/shared/protocol';

const j = (v: unknown) => JSON.stringify(v);
const schema = (s: z.ZodType) => JSON.stringify(z.toJSONSchema(s), null, 2);

const stationRows = STATIONS.map(
  (s) => `| \`${s.id}\` | ${ROOM_NAMES[s.room]} (\`${s.room}\`) | ${s.kind} | ${s.label} | ${s.taskId ? `taskId \`${s.taskId}\`` : s.sabotage ? `fixes \`${s.sabotage}\`` : 'emergencyButton, reportBody'} |`,
).join('\n');

const md = `# Space Mission station protocol (v1)

> Generated from \`src/shared/protocol.ts\` by \`pnpm docs:protocol\`. Do not edit by hand.
> The server validates every message against the same zod schema, so this document cannot drift from what the server accepts.

This is what ESP32 firmware needs to talk to the game server. One station = one ESP32 = one \`stationId\`.

## Connecting

- Join the game Wi-Fi (the local router; no internet needed).
- Open a WebSocket to \`ws://<laptop-ip>:3000/ws?role=station&id=<stationId>\`.
- Messages are UTF-8 JSON text frames, one message per frame, max 16 KB (keep them under 256 bytes).
- On connect the server immediately sends your current state: \`locked\`, \`sabotageActive\` and \`ledState\`. Send \`hello\` right after connecting.
- Send \`heartbeat\` every ${HEARTBEAT_MS / 1000} s. The server also sends WebSocket ping frames every ${HEARTBEAT_MS / 1000} s; reply with pong (arduinoWebSockets does this automatically). A station that is silent for ${STATION_TIMEOUT_MS / 1000} s shows as offline on the TV and admin.
- If the socket drops, reconnect after 1-2 s, then 2-4 s, up to ~10 s (add jitter). The server sends full state on every reconnect.
- If a second socket connects with the same \`stationId\`, the older one is closed with code \`4000 replaced\`.

Close codes from the server: \`4004 unknown-station\` (bad id), \`4005 kicked\` (the game master kicked this station; stop reconnecting until power cycle), \`4000 replaced\`.

### HTTP fallback

If WebSockets are not possible, \`POST http://<laptop-ip>:3000/api/station-event\` with the same JSON body (\`stationId\` is then required, including on \`heartbeat\`).
The response is \`{"ok":bool,"error"?:string,"replies":[...]}\`, where \`replies\` are server -> station messages queued for you since your last request (always ends with your current \`locked\` state).
Poll with a \`heartbeat\` every 1-2 s while in fallback mode so you receive sabotage alerts promptly.

## Stations

| stationId | Room | Kind | Label | Messages it sends |
|---|---|---|---|---|
${stationRows}

## Players and passes

Players carry an RFID pass. Send the UID exactly as read (hex). Case and separators are ignored, so \`04:A1:B2:C3\`, \`04a1b2c3\` and \`04 A1 B2 C3\` are equal.
The game master maps UIDs to players on /admin before the game (tap an unregistered pass on any station: its UID appears in the /admin event log, ready to copy).
The field is called \`playerId\` in messages; it carries the UID.

## Idempotency and ordering

Every message except \`heartbeat\` should carry:

- \`eventId\`: unique per event, e.g. \`"<stationId>-<bootNonce>-<seq>"\`. Resending the same \`eventId\` is safe: the server replays the original result and does nothing twice.
- \`seq\`: an integer that increases per message since boot (diagnostic; shown on /admin).

The server answers every message that has an \`eventId\` with an \`ack\`. **Retry until you get the ack** (e.g. after 1 s, 2 s, 4 s), reusing the same \`eventId\`. That makes button presses safe across Wi-Fi drops.

## Station -> server

| type | fields | when |
|---|---|---|
| \`hello\` | \`stationId\`, \`room\`, \`fw\` | right after connecting |
| \`heartbeat\` | optional \`uptimeMs\`, \`rssi\` | every ${HEARTBEAT_MS / 1000} s |
| \`taskProgress\` | \`stationId\`, \`playerId\` (UID), \`pct\` 0-100 | while a player is doing the task (optional, for LED feedback) |
| \`taskComplete\` | \`stationId\`, \`playerId\` (UID), \`taskId\` | the player finished the task |
| \`sabotageFixed\` | \`stationId\`, \`kind\` | the sabotage was fixed at this station (see below) |
| \`emergencyButton\` | \`stationId\`, optional \`playerId\` | the big button was pressed |
| \`reportBody\` | \`stationId\`, \`playerId\` (reporter's UID) | someone reports a body |

Examples:

\`\`\`json
${STATION_EXAMPLES.map(j).join('\n')}
\`\`\`

Task ids: ${Object.values(TASKS)
  .map((t) => `\`${t.id}\` (${t.name}, ${ROOM_NAMES[t.room]})`)
  .join(', ')}.

### Sabotage fixes

- **Lights** (\`electrical-lights\`), **Comms** (\`comms-panel\`): send \`sabotageFixed\` once when the physical fix is done.
- **Oxygen** (\`admin-oxygen\`): the server sends a 5-digit \`code\` in \`sabotageActive\` to this station only. Show it or validate keypad input against it; send \`sabotageFixed\` when the correct code is entered.
- **Reactor** (\`reactor-hand-a\` + \`reactor-hand-b\`): while a hand pad is held, send \`sabotageFixed\` every ~400 ms (new \`eventId\` each time). The reactor is fixed when both hands report within ${REACTOR_HOLD_WINDOW_MS} ms of each other. While waiting for the partner you get \`ledState\` \`progress\`.

Sending \`sabotageFixed\` when nothing is sabotaged is harmless (you get an \`error\` LED and \`ack.ok=false\`).

## Server -> station

| type | fields | meaning |
|---|---|---|
| \`ledState\` | \`pattern\`, \`color\` (\`#RRGGBB\`), optional \`reason\` | show this on the LEDs |
| \`sabotageActive\` | \`kind\` (\`lights\`/\`comms\`/\`oxygen\`/\`reactor\`/\`none\`), \`deadlineMs\`, optional \`code\` | a sabotage started (\`none\` = cleared). \`deadlineMs\` is milliseconds left when sent, 0 = no deadline. Count down locally. |
| \`locked\` | \`locked\` (bool) | ignore player input while locked (meetings, lobby, game over, button cooldown) |
| \`ack\` | \`eventId\`, \`ok\`, optional \`error\`, optional \`duplicate\` | reply to a message with an \`eventId\` |

LED patterns and the default colours the server sends:

| pattern | colour | suggested rendering |
|---|---|---|
${Object.entries(LED_COLORS)
  .map(([p, c]) => `| \`${p}\` | \`${c}\` | ${{ off: 'all off', idle: 'solid, dim', success: 'solid 1.5 s then idle', error: 'two quick blinks then idle', alarm: 'fast blink (4 Hz) until changed', progress: 'slow pulse', locked: 'solid, very dim' }[p]} |`)
  .join('\n')}

Common \`reason\` values: \`task-done\`, \`not-your-task\`, \`unknown-pass\`, \`locked\`, \`sabotage\`, \`fixed\`, \`waiting-for-partner\`, \`meeting\`, \`body-reported\`, \`button-cooldown\`, \`sabotage-active\`, \`no-body\`.

On the \`cafeteria-button\` station, \`locked\` applies to the emergency button only. Body reports are accepted whenever the game is in progress.

## Minimal firmware loop (pseudo-code)

\`\`\`c
setup:  wifi_connect(); ws_connect("/ws?role=station&id=electrical-wiring");
on_open:  send({"type":"hello","stationId":ID,"room":"electrical","fw":"1.0.0"});
every 5s: send({"type":"heartbeat","uptimeMs":millis(),"rssi":WiFi.RSSI()});
on_card(uid):
  if (locked) { led_error(); return; }
  id = next_event_id();                     // "<ID>-<boot>-<seq>"
  pending[id] = {"type":"taskComplete","stationId":ID,"playerId":uid,"taskId":"fix-wiring","eventId":id,"seq":seq};
  send(pending[id]);                        // resend every 1s until ack
on_message(m):
  if m.type == "ack":            pending.erase(m.eventId)
  if m.type == "ledState":       led_show(m.pattern, m.color)
  if m.type == "locked":         locked = m.locked
  if m.type == "sabotageActive": sabotage = m.kind; deadline = millis() + m.deadlineMs
\`\`\`

## JSON Schemas

### Station -> server

\`\`\`json
${schema(StationToServer)}
\`\`\`

### Server -> station

\`\`\`json
${schema(ServerToStation)}
\`\`\`
`;

writeFileSync(new URL('../docs/PROTOCOL.md', import.meta.url), md);
console.log('wrote docs/PROTOCOL.md');

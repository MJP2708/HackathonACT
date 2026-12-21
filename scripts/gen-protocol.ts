// Generates docs/PROTOCOL.md from the shared zod schemas + station list.
// Run: pnpm docs:protocol
import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { HEARTBEAT_MS, PLAYER_COLORS, REACTOR_HOLD_WINDOW_MS, ROOM_NAMES, STATIONS, STATION_TIMEOUT_MS, TASKS, type StationKind } from '../src/shared/constants';
import { DEFAULT_SETTINGS } from '../src/shared/views';
import { LED_COLORS, ServerToStation, STATION_EXAMPLES, StationToServer } from '../src/shared/protocol';

const j = (v: unknown) => JSON.stringify(v);
const schema = (s: z.ZodType) => JSON.stringify(z.toJSONSchema(s), null, 2);

const SENDS: Record<StationKind, (s: (typeof STATIONS)[number]) => string> = {
  task: (s) => `taskProgress, taskComplete (taskId \`${s.taskId}\`)`,
  sabotage: (s) => `sabotageFixed (fixes \`${s.sabotage}\`)`,
  emergency: () => 'emergencyButton, reportBody',
  roleBooth: () => 'tap',
  sabotagePanel: () => 'tap, press',
  voteBox: () => 'tap, vote',
};
const stationRows = STATIONS.map((s) => `| \`${s.id}\` | ${ROOM_NAMES[s.room]} (\`${s.room}\`) | ${s.kind} | ${s.label} | ${SENDS[s.kind](s)} |`).join('\n');

const md = `# Space Mission station protocol (v1)

> Generated from \`src/shared/protocol.ts\` by \`pnpm docs:protocol\`. Do not edit by hand.
> The server validates every message against the same zod schema, so this document cannot drift from what the server accepts.

This is what ESP32 firmware needs to talk to the game server. One station = one ESP32 = one \`stationId\`.
Players have **no phones**: every player action is an RFID pass tap at a station (task stations, the role booth, sabotage panels, the vote box).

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
| \`tap\` | \`stationId\`, \`uid\` | a pass was tapped on the role booth, a sabotage panel or the vote box |
| \`press\` | \`stationId\`, \`kind\` (\`lights\`/\`comms\`/\`oxygen\`/\`reactor\`) | a sabotage panel button was pressed |
| \`vote\` | \`stationId\`, \`target\` (seat colour index 0-11, or \`"skip"\`) | a vote box button was pressed |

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

### Role booth (\`role-booth\`)

A pass reader plus a small screen (128x64 OLED: 21 columns x 6 lines). Send \`tap\` with the UID. The server answers **only this station** with \`screen\`:

- During the game (scroll if there are more than 6 lines): \`{"type":"screen","kind":"role","role":"crew"|"impostor","text":"AVA: CREWMATE\\nTasks:\\n[ ] Fix Wiring (ELEC)\\n...","ms":8000}\`. Show \`text\` for \`ms\` milliseconds, then clear the screen. The task list shows \`[x]\` for done tasks, so players can come back to check.
- In the lobby: an \`info\` screen confirming the pass is registered. Unknown pass: an \`error\` screen (and the UID shows in the /admin log).

Mount the screen so only the person tapping can read it. Never mirror it anywhere else. The TV only learns *that* a player has checked their role, never what it said. Once everyone has checked in, the game starts 5 s later.

### Sabotage panels (\`*-sabotage\`)

Pass reader plus four buttons (Lights, Comms, Oxygen, Reactor). Anyone can use one; only the Impostor's presses count.

1. Player taps their pass: send \`tap\`.
2. Player presses a button: send \`press\` with the button's \`kind\`.

The server accepts the press only if the last tap on **this** panel was less than ${DEFAULT_SETTINGS.tapWindowSec} s ago (GM setting "Tap window"), and that player is alive, is the Impostor, the game is in play, no sabotage is active and the sabotage cooldown has ended. Otherwise the press is **silently ignored**. Each press uses up the tap. Any panel can trigger any sabotage.

> **Firmware rule: feedback for valid and invalid presses must be identical in light, sound and timing.**
> The server always replies the same way (\`ledState progress "armed"\` + \`ack ok:true\` to a tap, \`ledState success "pressed"\` + \`ack ok:true\` to a press) and never sends a sabotage panel \`sabotageActive\`, \`screen\` or an error.
> To be safe, play the tap and press feedback **locally, immediately, with a fixed duration**, without waiting for the server's reply. Retry until acked as usual, but never let the ack, a retry or a timeout change what the player sees or hears.
> Only \`locked\` (outside of play) may change the panel's look, and that depends only on the game phase.

### Vote box (\`vote-box\`)

Pass reader, a small screen, one coloured button per seat plus SKIP. Button *i* is seat colour *i*:
${PLAYER_COLORS.map((c, i) => `\`${i}\` ${c.name}`).join(', ')}. The TV voting board shows players in the same colour order.

1. During voting, the player taps their pass: send \`tap\`. The screen shows their name and "Press a colour or SKIP".
2. They press a colour button or SKIP within ${DEFAULT_SETTINGS.tapWindowSec} s: send \`vote\` with \`target\` = seat index or \`"skip"\`.
3. Success: \`screen\` \`kind:"voted"\` ("VOTE RECORDED") and \`ledState success\`. The reply **never** says who they voted for.

Refused (with an \`error\` screen and LED): pass unknown, not voting, ghost (dead player), already voted (unless the GM allows changing votes), no tap first, empty seat, or a dead target. After an empty seat or dead target the tap stays valid, so the player can press another button. The TV shows only a "VOTED" marker per player until the reveal.

## Server -> station

| type | fields | meaning |
|---|---|---|
| \`ledState\` | \`pattern\`, \`color\` (\`#RRGGBB\`), optional \`reason\` | show this on the LEDs |
| \`sabotageActive\` | \`kind\` (\`lights\`/\`comms\`/\`oxygen\`/\`reactor\`/\`none\`), \`deadlineMs\`, optional \`code\` | a sabotage started (\`none\` = cleared). \`deadlineMs\` is milliseconds left when sent, 0 = no deadline. Count down locally. |
| \`locked\` | \`locked\` (bool) | ignore player input while locked (meetings, lobby, game over, button cooldown). Role booth: open in lobby, role reveal and play. Vote box: open only while voting. Sabotage panels: open only during play |
| \`ack\` | \`eventId\`, \`ok\`, optional \`error\`, optional \`duplicate\` | reply to a message with an \`eventId\` |
| \`screen\` | \`kind\` (\`role\`/\`voted\`/\`info\`/\`error\`), optional \`role\`, \`text\`, \`ms\` | role booth and vote box only: show \`text\` (lines split by \`\\n\`) for \`ms\` ms |

LED patterns and the default colours the server sends:

| pattern | colour | suggested rendering |
|---|---|---|
${Object.entries(LED_COLORS)
  .map(([p, c]) => `| \`${p}\` | \`${c}\` | ${{ off: 'all off', idle: 'solid, dim', success: 'solid 1.5 s then idle', error: 'two quick blinks then idle', alarm: 'fast blink (4 Hz) until changed', progress: 'slow pulse', locked: 'solid, very dim' }[p]} |`)
  .join('\n')}

Common \`reason\` values: \`task-done\`, \`not-your-task\`, \`unknown-pass\`, \`locked\`, \`sabotage\`, \`fixed\`, \`waiting-for-partner\`, \`meeting\`, \`body-reported\`, \`button-cooldown\`, \`sabotage-active\`, \`no-body\`, \`role-shown\`, \`registered\`, \`ready\`, \`voted\`, \`tap-first\`, \`already-voted\`, \`dead-cannot-vote\`, \`armed\` and \`pressed\` (sabotage panels: always these two).

Sabotage alerts (\`sabotageActive\`) go to task, fix and emergency stations only. The role booth, vote box and sabotage panels never receive them.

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

# Space Mission station protocol (v1)

> Generated from `src/shared/protocol.ts` by `pnpm docs:protocol`. Do not edit by hand.
> The server validates every message against the same zod schema, so this document cannot drift from what the server accepts.

This is what ESP32 firmware needs to talk to the game server. One station = one ESP32 = one `stationId`.
Players have **no phones**: every player action is an RFID pass tap at a station (task stations, the role booth, sabotage panels, the vote box).

## Connecting

- Join the game Wi-Fi (the local router; no internet needed).
- Open a WebSocket to `ws://<laptop-ip>:3000/ws?role=station&id=<stationId>`.
- Messages are UTF-8 JSON text frames, one message per frame, max 16 KB (keep them under 256 bytes).
- On connect the server immediately sends your current state: `locked`, `sabotageActive` and `ledState`. Send `hello` right after connecting.
- Send `heartbeat` every 5 s. The server also sends WebSocket ping frames every 5 s; reply with pong (arduinoWebSockets does this automatically). A station that is silent for 12 s shows as offline on the TV and admin.
- If the socket drops, reconnect after 1-2 s, then 2-4 s, up to ~10 s (add jitter). The server sends full state on every reconnect.
- If a second socket connects with the same `stationId`, the older one is closed with code `4000 replaced`.

Close codes from the server: `4004 unknown-station` (bad id), `4005 kicked` (the game master kicked this station; stop reconnecting until power cycle), `4000 replaced`.

### HTTP fallback

If WebSockets are not possible, `POST http://<laptop-ip>:3000/api/station-event` with the same JSON body (`stationId` is then required, including on `heartbeat`).
The response is `{"ok":bool,"error"?:string,"replies":[...]}`, where `replies` are server -> station messages queued for you since your last request (always ends with your current `locked` state).
Poll with a `heartbeat` every 1-2 s while in fallback mode so you receive sabotage alerts promptly.

## Stations

| stationId | Room | Kind | Label | Messages it sends |
|---|---|---|---|---|
| `electrical-wiring` | Electrical (`electrical`) | task | Fix Wiring | taskProgress, taskComplete (taskId `fix-wiring`) |
| `electrical-lights` | Electrical (`electrical`) | sabotage | Lights Panel | sabotageFixed (fixes `lights`) |
| `medbay-scan` | Medbay (`medbay`) | task | Scan | taskProgress, taskComplete (taskId `scan`) |
| `comms-dish` | Communication (`communication`) | task | Align Dish | taskProgress, taskComplete (taskId `align-dish`) |
| `comms-panel` | Communication (`communication`) | sabotage | Comms Panel | sabotageFixed (fixes `comms`) |
| `admin-upload` | Admin (`admin`) | task | Upload Data | taskProgress, taskComplete (taskId `upload-data`) |
| `admin-oxygen` | Admin (`admin`) | sabotage | Oxygen Keypad | sabotageFixed (fixes `oxygen`) |
| `engine-refuel` | Engine (`engine`) | task | Refuel | taskProgress, taskComplete (taskId `refuel`) |
| `reactor-calibrate` | Reactor (`reactor`) | task | Calibrate | taskProgress, taskComplete (taskId `calibrate`) |
| `reactor-hand-a` | Reactor (`reactor`) | sabotage | Reactor Hand A | sabotageFixed (fixes `reactor`) |
| `reactor-hand-b` | Reactor (`reactor`) | sabotage | Reactor Hand B | sabotageFixed (fixes `reactor`) |
| `cafeteria-button` | Cafeteria (`cafeteria`) | emergency | Emergency Button | emergencyButton, reportBody |
| `role-booth` | Cafeteria (`cafeteria`) | roleBooth | Role Booth | tap |
| `vote-box` | Cafeteria (`cafeteria`) | voteBox | Vote Box | tap, vote |
| `electrical-sabotage` | Electrical (`electrical`) | sabotagePanel | Sabotage Panel | tap, press |
| `comms-sabotage` | Communication (`communication`) | sabotagePanel | Sabotage Panel | tap, press |
| `admin-sabotage` | Admin (`admin`) | sabotagePanel | Sabotage Panel | tap, press |
| `reactor-sabotage` | Reactor (`reactor`) | sabotagePanel | Sabotage Panel | tap, press |

## Players and passes

Players carry an RFID pass. Send the UID exactly as read (hex). Case and separators are ignored, so `04:A1:B2:C3`, `04a1b2c3` and `04 A1 B2 C3` are equal.
The game master maps UIDs to players on /admin before the game (tap an unregistered pass on any station: its UID appears in the /admin event log, ready to copy).
The field is called `playerId` in messages; it carries the UID.

## Idempotency and ordering

Every message except `heartbeat` should carry:

- `eventId`: unique per event, e.g. `"<stationId>-<bootNonce>-<seq>"`. Resending the same `eventId` is safe: the server replays the original result and does nothing twice.
- `seq`: an integer that increases per message since boot (diagnostic; shown on /admin).

The server answers every message that has an `eventId` with an `ack`. **Retry until you get the ack** (e.g. after 1 s, 2 s, 4 s), reusing the same `eventId`. That makes button presses safe across Wi-Fi drops.

## Station -> server

| type | fields | when |
|---|---|---|
| `hello` | `stationId`, `room`, `fw` | right after connecting |
| `heartbeat` | optional `uptimeMs`, `rssi` | every 5 s |
| `taskProgress` | `stationId`, `playerId` (UID), `pct` 0-100 | while a player is doing the task (optional, for LED feedback) |
| `taskComplete` | `stationId`, `playerId` (UID), `taskId` | the player finished the task |
| `sabotageFixed` | `stationId`, `kind` | the sabotage was fixed at this station (see below) |
| `emergencyButton` | `stationId`, optional `playerId` | the big button was pressed |
| `reportBody` | `stationId`, `playerId` (reporter's UID) | someone reports a body |
| `tap` | `stationId`, `uid` | a pass was tapped on the role booth, a sabotage panel or the vote box |
| `press` | `stationId`, `kind` (`lights`/`comms`/`oxygen`/`reactor`) | a sabotage panel button was pressed |
| `vote` | `stationId`, `target` (seat colour index 0-11, or `"skip"`) | a vote box button was pressed |

Examples:

```json
{"type":"hello","stationId":"electrical-wiring","room":"electrical","fw":"1.0.0"}
{"type":"taskProgress","stationId":"electrical-wiring","playerId":"04A1B2C3","pct":50,"eventId":"ew-1-12","seq":12}
{"type":"taskComplete","stationId":"electrical-wiring","playerId":"04A1B2C3","taskId":"fix-wiring","eventId":"ew-1-13","seq":13}
{"type":"sabotageFixed","stationId":"electrical-lights","kind":"lights","eventId":"el-1-4","seq":4}
{"type":"emergencyButton","stationId":"cafeteria-button","eventId":"cb-1-2","seq":2}
{"type":"reportBody","stationId":"cafeteria-button","playerId":"04A1B2C3","eventId":"cb-1-3","seq":3}
{"type":"tap","stationId":"role-booth","uid":"04A1B2C3","eventId":"rb-1-1","seq":1}
{"type":"tap","stationId":"electrical-sabotage","uid":"04A1B2C3","eventId":"es-1-7","seq":7}
{"type":"press","stationId":"electrical-sabotage","kind":"lights","eventId":"es-1-8","seq":8}
{"type":"tap","stationId":"vote-box","uid":"04A1B2C3","eventId":"vb-1-3","seq":3}
{"type":"vote","stationId":"vote-box","target":2,"eventId":"vb-1-4","seq":4}
{"type":"vote","stationId":"vote-box","target":"skip","eventId":"vb-1-5","seq":5}
{"type":"heartbeat","uptimeMs":123456,"rssi":-58}
```

Task ids: `fix-wiring` (Fix Wiring, Electrical), `scan` (Scan, Medbay), `align-dish` (Align Dish, Communication), `upload-data` (Upload Data, Admin), `refuel` (Refuel, Engine), `calibrate` (Calibrate, Reactor).

### Sabotage fixes

- **Lights** (`electrical-lights`), **Comms** (`comms-panel`): send `sabotageFixed` once when the physical fix is done.
- **Oxygen** (`admin-oxygen`): the server sends a 5-digit `code` in `sabotageActive` to this station only. Show it or validate keypad input against it; send `sabotageFixed` when the correct code is entered.
- **Reactor** (`reactor-hand-a` + `reactor-hand-b`): while a hand pad is held, send `sabotageFixed` every ~400 ms (new `eventId` each time). The reactor is fixed when both hands report within 1000 ms of each other. While waiting for the partner you get `ledState` `progress`.

Sending `sabotageFixed` when nothing is sabotaged is harmless (you get an `error` LED and `ack.ok=false`).

### Role booth (`role-booth`)

A pass reader plus a small screen (128x64 OLED: 21 columns x 6 lines). Send `tap` with the UID. The server answers **only this station** with `screen`:

- During the game (scroll if there are more than 6 lines): `{"type":"screen","kind":"role","role":"crew"|"impostor","text":"AVA: CREWMATE\nTasks:\n[ ] Fix Wiring (ELEC)\n...","ms":8000}`. Show `text` for `ms` milliseconds, then clear the screen. The task list shows `[x]` for done tasks, so players can come back to check.
- In the lobby: an `info` screen confirming the pass is registered. Unknown pass: an `error` screen (and the UID shows in the /admin log).

Mount the screen so only the person tapping can read it. Never mirror it anywhere else. The TV only learns *that* a player has checked their role, never what it said. Once everyone has checked in, the game starts 5 s later.

### Sabotage panels (`*-sabotage`)

Pass reader plus four buttons (Lights, Comms, Oxygen, Reactor). Anyone can use one; only the Impostor's presses count.

1. Player taps their pass: send `tap`.
2. Player presses a button: send `press` with the button's `kind`.

The server accepts the press only if the last tap on **this** panel was less than 10 s ago (GM setting "Tap window"), and that player is alive, is the Impostor, the game is in play, no sabotage is active and the sabotage cooldown has ended. Otherwise the press is **silently ignored**. Each press uses up the tap. Any panel can trigger any sabotage.

> **Firmware rule: feedback for valid and invalid presses must be identical in light, sound and timing.**
> The server always replies the same way (`ledState progress "armed"` + `ack ok:true` to a tap, `ledState success "pressed"` + `ack ok:true` to a press) and never sends a sabotage panel `sabotageActive`, `screen` or an error.
> To be safe, play the tap and press feedback **locally, immediately, with a fixed duration**, without waiting for the server's reply. Retry until acked as usual, but never let the ack, a retry or a timeout change what the player sees or hears.
> Only `locked` (outside of play) may change the panel's look, and that depends only on the game phase.

### Vote box (`vote-box`)

Pass reader, a small screen, one coloured button per seat plus SKIP. Button *i* is seat colour *i*:
`0` Red, `1` Yellow, `2` Blue, `3` White, `4` Green, `5` Orange, `6` Purple, `7` Cyan, `8` Brown, `9` Lime, `10` Charcoal, `11` Pink. The TV voting board shows players in the same colour order.

1. During voting, the player taps their pass: send `tap`. The screen shows their name and "Press a colour or SKIP".
2. They press a colour button or SKIP within 10 s: send `vote` with `target` = seat index or `"skip"`.
3. Success: `screen` `kind:"voted"` ("VOTE RECORDED") and `ledState success`. The reply **never** says who they voted for.

Refused (with an `error` screen and LED): pass unknown, not voting, ghost (dead player), already voted (unless the GM allows changing votes), no tap first, empty seat, or a dead target. After an empty seat or dead target the tap stays valid, so the player can press another button. The TV shows only a "VOTED" marker per player until the reveal.

## Server -> station

| type | fields | meaning |
|---|---|---|
| `ledState` | `pattern`, `color` (`#RRGGBB`), optional `reason` | show this on the LEDs |
| `sabotageActive` | `kind` (`lights`/`comms`/`oxygen`/`reactor`/`none`), `deadlineMs`, optional `code` | a sabotage started (`none` = cleared). `deadlineMs` is milliseconds left when sent, 0 = no deadline. Count down locally. |
| `locked` | `locked` (bool) | ignore player input while locked (meetings, lobby, game over, button cooldown). Role booth: open in lobby, role reveal and play. Vote box: open only while voting. Sabotage panels: open only during play |
| `ack` | `eventId`, `ok`, optional `error`, optional `duplicate` | reply to a message with an `eventId` |
| `screen` | `kind` (`role`/`voted`/`info`/`error`), optional `role`, `text`, `ms` | role booth and vote box only: show `text` (lines split by `\n`) for `ms` ms |

LED patterns and the default colours the server sends:

| pattern | colour | suggested rendering |
|---|---|---|
| `idle` | `#1E90FF` | solid, dim |
| `success` | `#00E050` | solid 1.5 s then idle |
| `error` | `#FF2020` | two quick blinks then idle |
| `alarm` | `#FF0000` | fast blink (4 Hz) until changed |
| `progress` | `#FFC000` | slow pulse |
| `locked` | `#404040` | solid, very dim |
| `off` | `#000000` | all off |

Common `reason` values: `task-done`, `not-your-task`, `unknown-pass`, `locked`, `sabotage`, `fixed`, `waiting-for-partner`, `meeting`, `body-reported`, `button-cooldown`, `sabotage-active`, `no-body`, `role-shown`, `registered`, `ready`, `voted`, `tap-first`, `already-voted`, `dead-cannot-vote`, `armed` and `pressed` (sabotage panels: always these two).

Sabotage alerts (`sabotageActive`) go to task, fix and emergency stations only. The role booth, vote box and sabotage panels never receive them.

On the `cafeteria-button` station, `locked` applies to the emergency button only. Body reports are accepted whenever the game is in progress.

## Minimal firmware loop (pseudo-code)

```c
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
```

## JSON Schemas

### Station -> server

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "oneOf": [
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "hello"
        },
        "stationId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40
        },
        "room": {
          "type": "string",
          "enum": [
            "electrical",
            "medbay",
            "communication",
            "admin",
            "engine",
            "reactor",
            "cafeteria"
          ]
        },
        "fw": {
          "type": "string",
          "maxLength": 32
        },
        "eventId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "seq": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      },
      "required": [
        "type",
        "stationId",
        "room",
        "fw"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "taskProgress"
        },
        "stationId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40
        },
        "playerId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40
        },
        "pct": {
          "type": "number",
          "minimum": 0,
          "maximum": 100
        },
        "eventId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "seq": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      },
      "required": [
        "type",
        "stationId",
        "playerId",
        "pct"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "taskComplete"
        },
        "stationId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40
        },
        "playerId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40
        },
        "taskId": {
          "type": "string",
          "enum": [
            "fix-wiring",
            "scan",
            "align-dish",
            "upload-data",
            "refuel",
            "calibrate"
          ]
        },
        "eventId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "seq": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      },
      "required": [
        "type",
        "stationId",
        "playerId",
        "taskId"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "sabotageFixed"
        },
        "stationId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40
        },
        "kind": {
          "type": "string",
          "enum": [
            "lights",
            "comms",
            "oxygen",
            "reactor"
          ]
        },
        "eventId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "seq": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      },
      "required": [
        "type",
        "stationId",
        "kind"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "emergencyButton"
        },
        "stationId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40
        },
        "playerId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40
        },
        "eventId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "seq": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      },
      "required": [
        "type",
        "stationId"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "reportBody"
        },
        "stationId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40
        },
        "playerId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40
        },
        "eventId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "seq": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      },
      "required": [
        "type",
        "stationId",
        "playerId"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "tap"
        },
        "stationId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40
        },
        "uid": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40
        },
        "eventId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "seq": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      },
      "required": [
        "type",
        "stationId",
        "uid"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "press"
        },
        "stationId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40
        },
        "kind": {
          "type": "string",
          "enum": [
            "lights",
            "comms",
            "oxygen",
            "reactor"
          ]
        },
        "eventId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "seq": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      },
      "required": [
        "type",
        "stationId",
        "kind"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "vote"
        },
        "stationId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40
        },
        "target": {
          "anyOf": [
            {
              "type": "integer",
              "minimum": 0,
              "maximum": 11
            },
            {
              "type": "string",
              "const": "skip"
            }
          ]
        },
        "eventId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "seq": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      },
      "required": [
        "type",
        "stationId",
        "target"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "heartbeat"
        },
        "stationId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 40
        },
        "uptimeMs": {
          "type": "number",
          "minimum": 0
        },
        "rssi": {
          "type": "number"
        },
        "eventId": {
          "type": "string",
          "minLength": 1,
          "maxLength": 64
        },
        "seq": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        }
      },
      "required": [
        "type"
      ],
      "additionalProperties": false
    }
  ]
}
```

### Server -> station

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "oneOf": [
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "ledState"
        },
        "pattern": {
          "type": "string",
          "enum": [
            "off",
            "idle",
            "success",
            "error",
            "alarm",
            "progress",
            "locked"
          ]
        },
        "color": {
          "type": "string",
          "pattern": "^#[0-9A-Fa-f]{6}$"
        },
        "reason": {
          "type": "string",
          "maxLength": 32
        }
      },
      "required": [
        "type",
        "pattern",
        "color"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "sabotageActive"
        },
        "kind": {
          "type": "string",
          "enum": [
            "lights",
            "comms",
            "oxygen",
            "reactor",
            "none"
          ]
        },
        "deadlineMs": {
          "type": "integer",
          "minimum": 0,
          "maximum": 9007199254740991
        },
        "code": {
          "type": "string"
        }
      },
      "required": [
        "type",
        "kind",
        "deadlineMs"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "locked"
        },
        "locked": {
          "type": "boolean"
        }
      },
      "required": [
        "type",
        "locked"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "ack"
        },
        "eventId": {
          "type": "string"
        },
        "ok": {
          "type": "boolean"
        },
        "error": {
          "type": "string"
        },
        "duplicate": {
          "type": "boolean"
        }
      },
      "required": [
        "type",
        "eventId",
        "ok"
      ],
      "additionalProperties": false
    },
    {
      "type": "object",
      "properties": {
        "type": {
          "type": "string",
          "const": "screen"
        },
        "kind": {
          "type": "string",
          "enum": [
            "role",
            "voted",
            "info",
            "error"
          ]
        },
        "role": {
          "type": "string",
          "enum": [
            "crew",
            "impostor"
          ]
        },
        "text": {
          "type": "string",
          "maxLength": 200
        },
        "ms": {
          "type": "integer",
          "exclusiveMinimum": 0,
          "maximum": 9007199254740991
        }
      },
      "required": [
        "type",
        "kind",
        "text",
        "ms"
      ],
      "additionalProperties": false
    }
  ]
}
```

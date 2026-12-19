# Space Mission station protocol (v1)

> Generated from `src/shared/protocol.ts` by `pnpm docs:protocol`. Do not edit by hand.
> The server validates every message against the same zod schema, so this document cannot drift from what the server accepts.

This is what ESP32 firmware needs to talk to the game server. One station = one ESP32 = one `stationId`.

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
| `electrical-wiring` | Electrical (`electrical`) | task | Fix Wiring | taskId `fix-wiring` |
| `electrical-lights` | Electrical (`electrical`) | sabotage | Lights Panel | fixes `lights` |
| `medbay-scan` | Medbay (`medbay`) | task | Scan | taskId `scan` |
| `comms-dish` | Communication (`communication`) | task | Align Dish | taskId `align-dish` |
| `comms-panel` | Communication (`communication`) | sabotage | Comms Panel | fixes `comms` |
| `admin-upload` | Admin (`admin`) | task | Upload Data | taskId `upload-data` |
| `admin-oxygen` | Admin (`admin`) | sabotage | Oxygen Keypad | fixes `oxygen` |
| `engine-refuel` | Engine (`engine`) | task | Refuel | taskId `refuel` |
| `reactor-calibrate` | Reactor (`reactor`) | task | Calibrate | taskId `calibrate` |
| `reactor-hand-a` | Reactor (`reactor`) | sabotage | Reactor Hand A | fixes `reactor` |
| `reactor-hand-b` | Reactor (`reactor`) | sabotage | Reactor Hand B | fixes `reactor` |
| `cafeteria-button` | Cafeteria (`cafeteria`) | emergency | Emergency Button | emergencyButton, reportBody |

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

Examples:

```json
{"type":"hello","stationId":"electrical-wiring","room":"electrical","fw":"1.0.0"}
{"type":"taskProgress","stationId":"electrical-wiring","playerId":"04A1B2C3","pct":50,"eventId":"ew-1-12","seq":12}
{"type":"taskComplete","stationId":"electrical-wiring","playerId":"04A1B2C3","taskId":"fix-wiring","eventId":"ew-1-13","seq":13}
{"type":"sabotageFixed","stationId":"electrical-lights","kind":"lights","eventId":"el-1-4","seq":4}
{"type":"emergencyButton","stationId":"cafeteria-button","eventId":"cb-1-2","seq":2}
{"type":"reportBody","stationId":"cafeteria-button","playerId":"04A1B2C3","eventId":"cb-1-3","seq":3}
{"type":"heartbeat","uptimeMs":123456,"rssi":-58}
```

Task ids: `fix-wiring` (Fix Wiring, Electrical), `scan` (Scan, Medbay), `align-dish` (Align Dish, Communication), `upload-data` (Upload Data, Admin), `refuel` (Refuel, Engine), `calibrate` (Calibrate, Reactor).

### Sabotage fixes

- **Lights** (`electrical-lights`), **Comms** (`comms-panel`): send `sabotageFixed` once when the physical fix is done.
- **Oxygen** (`admin-oxygen`): the server sends a 5-digit `code` in `sabotageActive` to this station only. Show it or validate keypad input against it; send `sabotageFixed` when the correct code is entered.
- **Reactor** (`reactor-hand-a` + `reactor-hand-b`): while a hand pad is held, send `sabotageFixed` every ~400 ms (new `eventId` each time). The reactor is fixed when both hands report within 1000 ms of each other. While waiting for the partner you get `ledState` `progress`.

Sending `sabotageFixed` when nothing is sabotaged is harmless (you get an `error` LED and `ack.ok=false`).

## Server -> station

| type | fields | meaning |
|---|---|---|
| `ledState` | `pattern`, `color` (`#RRGGBB`), optional `reason` | show this on the LEDs |
| `sabotageActive` | `kind` (`lights`/`comms`/`oxygen`/`reactor`/`none`), `deadlineMs`, optional `code` | a sabotage started (`none` = cleared). `deadlineMs` is milliseconds left when sent, 0 = no deadline. Count down locally. |
| `locked` | `locked` (bool) | ignore player input while locked (meetings, lobby, game over, button cooldown) |
| `ack` | `eventId`, `ok`, optional `error`, optional `duplicate` | reply to a message with an `eventId` |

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

Common `reason` values: `task-done`, `not-your-task`, `unknown-pass`, `locked`, `sabotage`, `fixed`, `waiting-for-partner`, `meeting`, `body-reported`, `button-cooldown`, `sabotage-active`, `no-body`.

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
    }
  ]
}
```

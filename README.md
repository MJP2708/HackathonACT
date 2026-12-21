# Space Mission

A live-action crew-vs-impostor game for the school fair. Eight players walk between seven rooms with an RFID pass and tap it on ESP32 stations: a role booth to see their secret role, task stations, sabotage panels (only the Impostor's presses count) and a vote box. **No phones.** A TV shows the whole game, and a game master runs it from a laptop.

Everything runs on **one laptop on a local router**: Next.js pages, the WebSocket server and the authoritative game state, all in one Node process. The hardware isn't needed to play: `/sim` simulates every station.

| Page | Who | What |
|---|---|---|
| `/tv` | The big screen | Lobby with QR code, ship map, task bar, sabotage alerts, meetings, voting, ejection, game over. No input. |
| `/admin` | Game master (PIN) | Players and pass UIDs, settings, start/reset, force meeting, deaths, sabotage, station health, live event log, TV volume. |
| `/sim` | Testing (PIN) | One panel per station (including role booth, sabotage panels and vote box), act as any pass, chaos mode, **Run full demo game**. |

`/play` (a phone page per player) still exists as a hidden dev fallback. It only works when "Dev only: allow /play phone clients" is ticked in `/admin` settings.

Stations connect to `ws://<laptop-ip>:3000/ws?role=station&id=<stationId>`. See [docs/PROTOCOL.md](docs/PROTOCOL.md) for the firmware contract and [docs/DECISIONS.md](docs/DECISIONS.md) for rule choices.

## Requirements

- Node.js 22+ (tested on 26) and pnpm (`npm i -g pnpm`)
- A laptop and a Wi-Fi router. Internet is only needed for `pnpm install`, `pnpm build`, and Neon persistence (optional).

## Environment variables

Create `.env` (or export them in the shell):

| Variable | Required | Default | What it does |
|---|---|---|---|
| `ADMIN_PIN` | Yes, on event day | `1234` (with a warning) | PIN for `/admin` and `/sim`. |
| `DATABASE_URL` | No | unset = memory only | Neon Postgres connection string. Stores games, players, an append-only event log and votes. If Neon is unreachable the game keeps running and writes wait in memory. |
| `PORT` | No | `3000` | Port for everything (pages, `/ws`, `/api/*`). |
| `PUBLIC_HOST` | No | detected LAN IP | Host used in the join QR code / URL. Set this if the detected IP is wrong. |

The server doesn't read `.env` itself. Load it with `set -a; source .env; set +a`, or prefix the command.

## Run it

```bash
pnpm install
pnpm test                 # state machine, pass stations, TV leak test, persistence
ADMIN_PIN=4242 pnpm dev   # development, hot reload
```

On event day use a production build. It's faster and the fonts are bundled, so no internet is needed afterwards:

```bash
pnpm build                                  # do this at home, with internet
ADMIN_PIN=4242 DATABASE_URL='postgres://...' pnpm start
```

The server prints the URLs with your LAN IP:

```
  TV:        http://192.168.1.20:3000/tv
  Admin:     http://192.168.1.20:3000/admin
  Simulator: http://192.168.1.20:3000/sim
  Stations:  ws://192.168.1.20:3000/ws?role=station&id=<stationId>
```

### Try a full game with no hardware

1. Open `/tv` and click **Click to start** (this turns on sound).
2. Open `/sim`, enter the PIN, and press **Run full demo game**. It registers 8 players and plays about 3 minutes through the stations only: everyone taps the role booth, a crewmate presses a sabotage panel (nothing happens), the Impostor sabotages Lights/Comms/Reactor from panels, the GM records a kill, a body report, a tied vote at the vote box, an emergency meeting, and the Impostor ejected.
3. **Chaos mode** fires random valid events instead.

Other useful commands:

```bash
ADMIN_PIN=4242 pnpm smoke          # end-to-end test over real sockets; prints station->TV latency
pnpm docs:protocol                 # regenerate docs/PROTOCOL.md from the zod schema
pnpm typecheck
pnpm db:push                       # optional: create tables with drizzle-kit (the server also does this at startup)
```

## Finding the laptop's LAN IP

The server prints it on startup and the TV lobby shows it under the QR code. To check by hand:

- **Linux:** `ip -4 addr show` (look for `192.168.x.x` or `10.x.x.x` on your Wi-Fi/Ethernet interface)
- **macOS:** `ipconfig getifaddr en0` (Wi-Fi) or `en1`
- **Windows:** `ipconfig`, under "IPv4 Address" of the Wi-Fi adapter

`curl http://<ip>:3000/api/health` from another device should return `{"ok":true,...}`. If not, allow Node through the laptop firewall (port 3000 TCP).

## Event-day checklist

**The day before**
- [ ] `pnpm install && pnpm build` with internet. Copy the whole folder, including `node_modules` and `.next`.
- [ ] Set a real `ADMIN_PIN`. Decide whether to use Neon (`DATABASE_URL`) or memory only.
- [ ] Charge the laptop, TV stick and phones. Bring the laptop charger and a spare router power supply.
- [ ] Print the room signs, and the oxygen code card if your keypad needs one.

**Network**
- [ ] Router on its own SSID, e.g. `SPACE-MISSION`, WPA2, 2.4 GHz enabled (ESP32 only does 2.4 GHz).
- [ ] Give the laptop a **static IP or a DHCP reservation**, e.g. `192.168.1.20`, so the QR code and firmware URL never change. Set `PUBLIC_HOST` to it.
- [ ] Turn off laptop sleep and Wi-Fi power saving. Plug the laptop into the router with Ethernet if you can.
- [ ] Allow port 3000 through the laptop firewall.
- [ ] `curl http://192.168.1.20:3000/api/health` from a phone or another laptop.

**Setup**
- [ ] Start the server: `ADMIN_PIN=... pnpm start`.
- [ ] TV: open `http://<ip>:3000/tv` in full screen and click **Click to start**. Check sound with a test sabotage from `/admin`, then **Clear** it.
- [ ] Admin: open `/admin` on the GM laptop or tablet.
- [ ] Register passes: tap each unregistered pass on any station (the role booth is easiest). Its UID appears in the `/admin` event log (**passes** tab); paste it into the player's **Pass UID** cell. Tap again at the role booth: it should greet the player by name.
- [ ] **Test every station.** All 18 must show *online* in the Stations table, with firmware version and RSSI. For each one:
  - [ ] Task stations (6): tap a registered pass, check the LED goes green and the room flashes on the TV (in a test game).
  - [ ] Role booth: in a test game, each test pass shows the right role and task list, and the screen faces only the person tapping.
  - [ ] Sabotage panels (4): with "Show secrets" on, tap a crew pass and press a button, then the Impostor's pass. The panel must look, sound and feel **exactly the same** both times; only the Impostor's press appears as ACCEPTED in the Sabotage log and sets off the TV.
  - [ ] Lights, Comms, Oxygen: trigger, fix at the station, check the TV alert clears.
  - [ ] Reactor: trigger, hold **both** hands, check it clears; hold one hand only and check it doesn't.
  - [ ] Cafeteria button: emergency meeting, and a body report after marking someone dead.
  - [ ] Vote box: in a meeting, tap and press each colour button. Check the vote lands on the right player in `/admin` (Votes tab) and the box only says "VOTE RECORDED". Check a dead pass is refused.
  - [ ] Pull a station's power, check it shows *offline* within ~12 s and comes back by itself.
- [ ] Run one short test game (or the simulator demo) start to finish, then **Reset to lobby**.

**During the fair**
- [ ] Between rounds: **Reset to lobby** keeps players and UIDs; **Remove** people who leave.
- [ ] Players report kills to the GM, who uses **Record a kill** on `/admin` (victim, and who tagged them if known). The TV only shows the death once a body is reported or a meeting starts.
- [ ] If a station misbehaves: **Kick** it on `/admin` (it stays out until you press **Allow**). The GM can force or stop meetings, mark deaths, and trigger or clear sabotage by hand.
- [ ] If the laptop restarts, game state is lost (it lives in memory), but the TV and stations reconnect by themselves. Re-register players, or keep the `/admin` tab open to copy UIDs.

## Project layout

```
server.ts                  custom server: Next + /ws + /api/station-event + /api/join + /api/health
src/shared/                constants (rooms, stations, colours), zod protocol, view types, patch diff
src/server/engine.ts       authoritative game state machine (pure, time injected), incl. role booth, sabotage panels, vote box
src/server/projection.ts   what each channel may see (TV view is filtered)
src/server/hub.ts          sockets, auth, patches, station routing, idempotency
src/server/persist.ts      batched Neon writer (never blocks the game)
src/client/                socket hook, audio synth, SVG art, TV components, simulator + demo
app/{tv,play,admin,sim}    pages
tests/                     vitest: engine rules, pass stations, TV leak test, persistence
docs/PROTOCOL.md           ESP32 firmware contract (generated)
```

## Audio

All sounds are original and synthesized in code, so it works with zero audio files. To use real recordings, put files in `public/sounds/` and set `"file"` in `public/sounds/manifest.json`:

```json
{ "id": "siren", "file": "siren.mp3", "volume": 0.55, "loop": true }
```

Sound ids: `hum`, `taskComplete`, `progressTick`, `siren`, `meetingStinger`, `voteCast`, `voteReveal`, `ejectWhoosh`, `victory`, `defeat`, `click`. Master mute and volume are on `/admin`.

The game is original. It uses no Among Us audio, art, logo or fonts.

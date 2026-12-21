# Decisions

Where the brief was ambiguous I picked the simplest option that keeps the game fair and the TV safe. Each entry says where to change it.

## Game rules

- **Reporting a body.** `reportBody.playerId` is the *reporter's* pass. The body is every player who is dead but not yet public. A report with no unreported death is rejected (`no-body`), and dead players can't report. (`engine.reportBody`)
- **When deaths become public.** The GM marks a death on `/admin` (optionally recording who made the kill, which is a secret log line). The TV only shows it once a meeting starts (body report or emergency). Until then the TV alive count does not change, so the TV can't give away a fresh kill. All deaths become public at every meeting, as in the real game. (`PublicPlayer.alive`)
- **Fake tasks.** The Impostor gets N fake tasks. Tapping one gives the same green "success" LED, but the bar doesn't move and the room doesn't flash, just as the real task bar can expose a faker. (`engine.handleStation`)
- **Task bar.** It counts all crew tasks, including tasks of dead crew; ghosts keep doing tasks. The bar always updates live (no "meetings only" mode).
- **Ties and skips.** Most votes wins. Any tie at the top (including a tie with Skip) means no ejection. If Skip has the most votes, or nobody voted, no one is ejected. Not voting counts as abstaining. Voting ends early when every living player has voted. With "votes can be changed" on, it instead ends 5 s after the last living player votes, so there is still a moment to change.
- **Win checks.** The parity win (crew ≤ impostors) applies as soon as a death happens during play. After a meeting it is checked only after the ejection screen has played. A full task bar wins for the crew immediately.
- **Minimum players:** `2 × impostorCount + 1` (3 for one impostor), so the game can't start already won.
- **Emergency button.** It is blocked during any active sabotage and for `emergencyCooldownSec` after play starts or resumes. There's no per-player meeting limit, because the button station may not have a reader (`playerId` is optional on `emergencyButton`). The GM's "Force meeting" bypasses all of this.
- **Sabotage.** Only one is active at a time. A meeting clears any active sabotage. The cooldown restarts when a sabotage ends and when play resumes after a meeting. The GM can trigger or clear one at any time, ignoring the cooldown. Lights and Comms have no deadline; Oxygen and Reactor have `criticalSabotageSec` (default 60 s, longer than the video game because people have to walk).
- **Reactor two-hand fix.** The contract only has `sabotageFixed`, so each hand station repeats it every ~400 ms while held. The reactor is fixed when both hands report within 1000 ms of each other. (`REACTOR_HOLD_WINDOW_MS`)
- **Oxygen code.** The server makes a 5-digit code and sends it, in `sabotageActive.code`, only to the `admin-oxygen` station (plus `/admin`). It is never sent to the TV. How players learn the code (station screen, printed card) is up to the hardware design.
- **Station `locked`.** Task stations are locked outside `playing`. Sabotage stations are unlocked only while their sabotage is active. On `cafeteria-button`, `locked` covers the emergency button only; body reports are always accepted during play.
- **Confirm ejects** is on by default. When it's off, the TV says only "X was ejected" and never receives the alignment (the server leaves it out of the TV view). The remaining-impostor count is also shown only when confirm ejects is on, because otherwise it would give the answer away.

- **Stopping a meeting.** "Stop meeting" on `/admin` ends a meeting or vote with no result and no ejection, and play resumes with fresh cooldowns.

## No phones: passes and stations

Players carry only an RFID pass. Everything they do is a tap at a station.

- **Role booth** (`role-booth`, in the Cafeteria). One booth, a small screen. The role screen also lists the player's tasks (with done marks), because without phones there is nowhere else to see them. The Impostor's screen says "Fake tasks" and names any partner Impostors. The booth is open in the lobby (to check a pass is registered), during role reveal and during play. It is closed in meetings, so nobody taps it in front of everyone.
- **Role reveal waits for the booth.** Default `roleRevealSec` is now 90 s (max 300). When every player has tapped the booth, play starts 5 s later. The TV and `/admin` show who has checked in (never what they saw). The GM can skip the timer.
- **Sabotage panels**: one each in Electrical, Communication, Admin and Reactor (`*-sabotage`). Each has all four sabotage buttons, and any panel can trigger any sabotage (simplest wiring, and the Impostor isn't tied to the room they sabotage). A press counts only after a tap on the same panel within `tapWindowSec` (default 10 s), by an alive Impostor, during play, with no active sabotage and the cooldown over. Each press uses up the tap.
- **Identical feedback.** Every panel tap gets `ledState progress "armed"` + `ack ok:true`, and every press gets `ledState success "pressed"` + `ack ok:true`, whatever happened. Panels are never sent `sabotageActive`, `screen` or errors, and they are locked only by game phase (not by cooldown or an active sabotage). A test checks the replies are byte-identical. The TV siren still goes off for a valid press, so anyone watching the person who pressed learns something. That is part of the game, like being seen at a vent.
- **The GM sees every press** in the `/admin` Sabotage log tab, with the reason it was ignored (e.g. "not the Impostor"). Those lines reveal roles, so they are marked secret and hidden until "Show secrets" is ticked, like roles, live votes and the sabotage trigger.
- **Vote box** (`vote-box`, in the Cafeteria). One button per seat colour (index = `PLAYER_COLORS` order) plus SKIP. The TV voting board is sorted by colour, so it matches the box. Tap then press within the tap window; the tap is used up by a successful vote. After pressing an empty seat or a dead player's seat, the tap stays valid so the player can try again. The screen says "VOTE RECORDED", never the choice. Errors (ghost, already voted, no tap) are shown openly: they reveal nothing secret.
- **Unknown passes** at any station are logged with their UID (Passes tab on `/admin`) so the GM can register them. On a sabotage panel an unknown pass still gets the normal "armed" light.
- **`/play` is a hidden dev fallback.** It is no longer linked from the home page or the TV, and it only works when the GM ticks "Dev only: allow /play phone clients" in settings (default off). When it is off, `/api/join` and player sockets are refused, and already-connected phones are disconnected. Without this, anyone could open `/play` and claim a registered player's name to read their role.
- **The TV lobby** shows how to play (get a pass, tap the role booth, tap stations, vote at the box) instead of a QR code and join code. The join code appears only on `/admin`, and only when phones are enabled.

## Protocol

- Over WebSocket, the server already knows which station is on the socket, so `stationId` is optional on `heartbeat` (it's required over HTTP).
- Added `ack` (server → station) so firmware can retry safely, plus optional `eventId` and `seq` on every station message. Dedupe uses a per-station LRU of 256 `eventId`s.
- The brief's `screen{type:"role",role,text}` is sent as `{"type":"screen","kind":"role","role":...,"text":...,"ms":...}`, because `type` is already the message name in every message. `kind` is also used for the vote box (`voted`, `info`, `error`). `ms` says how long to show it.
- `vote.target` is a seat colour index (0-11) or `"skip"`, as the brief describes. Seats follow colours, not join order, so a player keeps their button for the whole game.
- Sabotage alerts (`sabotageActive`) go only to task, fix and emergency stations. The old `"*"` broadcast was removed, so the new stations never receive them.
- `sabotageActive.deadlineMs` is **milliseconds remaining when sent**, not an epoch time, because ESP32s have no synced clock. `kind: "none"` clears a sabotage.
- `playerId` in station messages carries the RFID UID. The server also accepts internal ids (`p1`, …), which the simulator uses when a player has no UID.
- `POST /api/station-event` is handled by the custom server, not a Next route handler, so it shares the in-memory game state directly.
- There is no auth for stations or TV on the LAN. The TV channel is safe by design (it's a filtered projection). Admin and the simulator need `ADMIN_PIN`.

## Realtime

- Views are recomputed per channel (TV, admin, each player) after every event **and** on a 100 ms clock tick, then diffed. Only changed keys go out as patches (`{p:[path], v}`); arrays are replaced whole (they're small). Clients detect a sequence gap and ask for a resync snapshot.
- Countdowns are sent as absolute server deadlines. Clients estimate the clock offset from `hello` and `pong`, so there's no per-second traffic.
- Measured on localhost: station event → TV patch p50 ≈ 0.7 ms, max < 10 ms; average TV patch ≈ 105 bytes.

## Persistence

- Neon is reached with `@neondatabase/serverless` over HTTP through Drizzle (`drizzle-orm/neon-http`). Tables are created at startup with `CREATE TABLE IF NOT EXISTS`, so event day needs no migration step (`pnpm db:push` also works).
- Every engine log entry goes to `events` (unique on `boot_id, seq`, so a retried batch doesn't duplicate rows). `games`, `players` and `votes` are derived from the `gameStarted`, `gameOver` and `votesResolved` entries. The writer flushes every 1 s in batches of up to 500, with a 10 s timeout and exponential backoff up to 30 s, and an in-memory queue capped at 20,000 entries. **Nothing is written to local disk.** If the laptop dies while Neon is down, queued events are lost; the game itself never depends on the database.

## Presentation

- **Ship map layout.** The real venue layout wasn't given, so the map is an original top-down hull with the 7 rooms. Room rectangles are one config object (`MAP_LAYOUT` in `src/client/tv/ShipMap.tsx`), so it can be rearranged to match the real rooms.
- **TV game over.** The TV is shared, so it shows both sides: "CREW: VICTORY" and "IMPOSTOR: DEFEAT" (or the reverse). Each phone shows a personal Victory/Defeat.
- **The dev phone page doesn't reveal roles at a glance.** The role is shown only while you hold the role card. Task lists look the same for crew and impostor, and sabotage controls sit in a collapsed "Actions" card that every player has.
- **Admin hides secrets by default** ("Show secrets" toggle: roles, live votes, who sabotaged, secret log lines), so a passer-by can't read the GM screen.
- **Fonts:** Bungee (display) and Atkinson Hyperlegible (body, designed for legibility), self-hosted via `next/font` at build time, so **run `pnpm build` while you still have internet**; the event-day router can be offline.
- **Colours** are ordered so colours that are easy to confuse with colour blindness (red/green/brown, yellow/orange/lime, blue/purple, white/cyan/pink) are never next to each other in the 2-column voting grid. Names are always shown, so colour is never the only cue.
- **Sound.** All sounds are original, synthesized in the browser (`src/client/audio.ts`). Set `file` in `public/sounds/manifest.json` to use a real recording. Lights/Comms sabotage plays a 2.4 s siren burst; Reactor/Oxygen loop the siren until fixed.
- **TV kiosk mode.** `/tv?gate=0` skips the "Click to start" gate, for kiosk browsers that allow autoplay (and for screenshots). Without autoplay permission, sound stays off in that mode.

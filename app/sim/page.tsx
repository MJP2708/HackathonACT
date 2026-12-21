'use client';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { PLAYER_COLORS, ROOM_NAMES, SABOTAGE_KINDS, SABOTAGE_LABEL, TASKS } from '@/shared/constants';
import type { AdminView } from '@/shared/views';
import { RoomIcon } from '@/client/art';
import { PinGate, usePin } from '@/client/PinGate';
import { runChaos, runDemo } from '@/client/demo';
import { SimFleet, type SimStation } from '@/client/simFleet';
import { useGameSocket, useTicker } from '@/client/useGameSocket';
import './sim.css';

export default function SimPage() {
  const [pin, setPin] = usePin();
  const sock = useGameSocket<AdminView>(pin ? `role=admin&pin=${encodeURIComponent(pin)}` : null);
  if (!pin || sock.status === 'rejected') return <PinGate title="Station Simulator" error={sock.rejected} onPin={setPin} />;
  return <Sim sock={sock} />;
}

function Sim({ sock }: { sock: ReturnType<typeof useGameSocket<AdminView>> }) {
  const fleet = useMemo(() => new SimFleet(), []);
  useSyncExternalStore(fleet.subscribe, fleet.getVersion, fleet.getVersion);
  useTicker(500);
  const v = sock.view;
  const viewRef = useRef(v);
  viewRef.current = v;
  const [uid, setUid] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const [running, setRunning] = useState<null | 'demo' | 'chaos'>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => fleet.disconnectAll(), [fleet]);

  const addLog = (line: string) => setLog((l) => [`${new Date().toLocaleTimeString()}  ${line}`, ...l].slice(0, 80));

  const start = (kind: 'demo' | 'chaos') => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setRunning(kind);
    const ctx = { admin: sock.admin, view: () => viewRef.current, serverNow: sock.serverNow, fleet, log: addLog, signal: ac.signal };
    (kind === 'demo' ? runDemo(ctx) : runChaos(ctx))
      .then(() => addLog(`${kind} finished`))
      .catch((e: Error) => addLog(e.message === 'aborted' ? `${kind} stopped` : `${kind} error: ${e.message}`))
      .finally(() => {
        if (abortRef.current === ac) setRunning(null);
      });
  };
  const stop = () => abortRef.current?.abort();

  const players = v?.players ?? [];

  return (
    <main className="sim">
      <header className="sim-head">
        <h1>Station Simulator</h1>
        <span className={`pill ${sock.status === 'live' ? 'ok' : 'bad'}`}>{sock.status}</span>
        {v && (
          <span className="pill">
            phase: {v.phase} · code {v.code}
          </span>
        )}
        <div style={{ flex: 1 }} />
        <button className="btn green" onClick={() => fleet.connectAll()}>
          All online
        </button>
        <button className="btn" onClick={() => fleet.disconnectAll()}>
          All offline
        </button>
        {running ? (
          <button className="btn red" onClick={stop}>
            Stop {running}
          </button>
        ) : (
          <>
            <button className="btn" onClick={() => start('chaos')}>
              Chaos mode
            </button>
            <button className="btn yellow big" onClick={() => start('demo')}>
              Run full demo game
            </button>
          </>
        )}
      </header>

      <section className="sim-pass panel">
        <h2>Act as a pass</h2>
        <div className="pass-row">
          <input type="text" placeholder="Type an RFID UID, e.g. 04A1B2C3" value={uid} onChange={(e) => setUid(e.target.value)} className="mono" style={{ width: 280 }} />
          {players.map((p) => (
            <button
              key={p.id}
              className={`pass ${uid && p.uid === uid ? 'on' : ''}`}
              style={{ background: PLAYER_COLORS[p.color].body }}
              onClick={() => setUid(p.uid ?? p.id)}
              title={p.uid ?? 'no UID registered, sends player id'}
            >
              {p.name}
              {v?.phase !== 'lobby' && p.role === 'impostor' ? ' (imp)' : ''}
              {!p.alive ? ' (dead)' : ''}
            </button>
          ))}
          {players.length === 0 && <span className="muted">No players yet. Register them on /admin or run the demo.</span>}
        </div>
        {uid && players.length > 0 && <MyTasks v={v!} uid={uid} />}
      </section>

      <section className="sim-grid">
        {fleet.stations.map((s) => (
          <StationPanel key={s.def.id} s={s} uid={uid} seats={players.map((p) => p.color).sort((a, b) => a - b)} />
        ))}
      </section>

      <section className="panel sim-log">
        <h2>Script log</h2>
        <div className="mono">
          {log.map((l, i) => (
            <div key={i}>{l}</div>
          ))}
        </div>
      </section>
    </main>
  );
}

function MyTasks({ v, uid }: { v: AdminView; uid: string }) {
  const p = v.players.find((x) => x.uid === uid || x.id === uid);
  if (!p || p.tasks.length === 0) return null;
  return (
    <div className="muted" style={{ marginTop: 10 }}>
      {p.name}&apos;s tasks:{' '}
      {p.tasks.map((t) => (
        <span key={t.id} className={`pill ${t.done ? 'ok' : ''}`} style={{ marginRight: 6 }}>
          {TASKS[t.id].name} · {ROOM_NAMES[TASKS[t.id].room]}
          {t.fake ? ' (fake)' : ''}
        </span>
      ))}
    </div>
  );
}

function StationPanel({ s, uid, seats }: { s: SimStation; uid: string; seats: number[] }) {
  const { def, st } = s;
  const holdRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [pct, setPct] = useState(50);
  const remaining = st.sabotage.deadlineMs ? Math.max(0, st.sabotage.deadlineMs - (Date.now() - st.sabotage.at)) : 0;
  const send = s.send.bind(s);
  const needUid = !uid;

  const startHold = () => {
    if (holdRef.current) return;
    void send({ type: 'sabotageFixed', kind: 'reactor' });
    holdRef.current = setInterval(() => void send({ type: 'sabotageFixed', kind: 'reactor' }), 400);
  };
  const endHold = () => {
    if (holdRef.current) clearInterval(holdRef.current);
    holdRef.current = null;
  };

  return (
    <div className={`station panel ${st.connected ? '' : 'off'}`}>
      <div className="st-head">
        <RoomIcon room={def.room} size={34} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="st-title">{def.label}</div>
          <div className="muted mono st-id">{def.id}</div>
        </div>
        <div className={`led led-${st.led.pattern}`} style={{ background: st.led.color }} title={`${st.led.pattern} ${st.led.reason ?? ''}`} />
      </div>
      <div className="st-status">
        <span className={`pill ${st.connected ? 'ok' : 'bad'}`}>{st.connected ? (st.viaHttp ? 'http' : 'ws') : 'offline'}</span>
        <span className={`pill ${st.locked ? '' : 'warn'}`}>{st.locked ? 'locked' : 'unlocked'}</span>
        {st.sabotage.kind !== 'none' && (
          <span className="pill bad">
            {st.sabotage.kind}
            {remaining ? ` ${Math.ceil(remaining / 1000)}s` : ''}
            {st.sabotage.code ? ` code ${st.sabotage.code}` : ''}
          </span>
        )}
        {st.led.reason && <span className="pill">{st.led.reason}</span>}
      </div>
      <div className="st-actions">
        {st.enabled ? (
          <button className="btn small" onClick={() => s.disconnect()}>
            Disconnect
          </button>
        ) : (
          <button className="btn small green" onClick={() => s.connect()}>
            Connect
          </button>
        )}
        <label className="muted http-toggle">
          <input type="checkbox" checked={st.viaHttp} onChange={(e) => s.setViaHttp(e.target.checked)} /> HTTP
        </label>
        <button className="btn small" disabled={!st.connected} onClick={() => send({ type: 'hello', room: def.room, fw: 'sim-1.0' })}>
          hello
        </button>
        <button className="btn small" disabled={!st.connected} onClick={() => send({ type: 'heartbeat', uptimeMs: 1000 })}>
          heartbeat
        </button>
      </div>
      <div className="st-actions">
        {def.kind === 'task' && (
          <>
            <input type="range" min={0} max={100} step={5} value={pct} onChange={(e) => setPct(Number(e.target.value))} style={{ width: 80 }} />
            <button className="btn small" disabled={!st.connected || needUid} onClick={() => send({ type: 'taskProgress', playerId: uid, pct })}>
              progress {pct}%
            </button>
            <button className="btn small yellow" disabled={!st.connected || needUid} onClick={() => send({ type: 'taskComplete', playerId: uid, taskId: def.taskId! })}>
              taskComplete
            </button>
          </>
        )}
        {def.kind === 'sabotage' && def.sabotage !== 'reactor' && (
          <button className="btn small cyan" disabled={!st.connected} onClick={() => send({ type: 'sabotageFixed', kind: def.sabotage! })}>
            sabotageFixed
          </button>
        )}
        {def.sabotage === 'reactor' && (
          <button
            className="btn small cyan"
            disabled={!st.connected}
            onPointerDown={startHold}
            onPointerUp={endHold}
            onPointerLeave={endHold}
          >
            hold hand (press)
          </button>
        )}
        {(def.kind === 'roleBooth' || def.kind === 'sabotagePanel' || def.kind === 'voteBox') && (
          <button className="btn small yellow" disabled={!st.connected || needUid} onClick={() => send({ type: 'tap', uid })}>
            tap pass
          </button>
        )}
        {def.kind === 'sabotagePanel' &&
          SABOTAGE_KINDS.map((k) => (
            <button key={k} className="btn small red" disabled={!st.connected} onClick={() => send({ type: 'press', kind: k })}>
              {SABOTAGE_LABEL[k]}
            </button>
          ))}
        {def.kind === 'voteBox' && (
          <div className="seat-row">
            {seats.map((c) => (
              <button
                key={c}
                className="seat"
                disabled={!st.connected}
                style={{ background: PLAYER_COLORS[c].body }}
                title={`seat ${c} (${PLAYER_COLORS[c].name})`}
                onClick={() => send({ type: 'vote', target: c })}
              />
            ))}
            <button className="btn small" disabled={!st.connected} onClick={() => send({ type: 'vote', target: 'skip' })}>
              skip
            </button>
          </div>
        )}
        {def.kind === 'emergency' && (
          <>
            <button className="btn small red" disabled={!st.connected} onClick={() => send(uid ? { type: 'emergencyButton', playerId: uid } : { type: 'emergencyButton' })}>
              emergencyButton
            </button>
            <button className="btn small yellow" disabled={!st.connected || needUid} onClick={() => send({ type: 'reportBody', playerId: uid })}>
              reportBody
            </button>
          </>
        )}
      </div>
      {(def.kind === 'roleBooth' || def.kind === 'voteBox') && (
        <pre className={`oled ${st.screen && st.screen.until > Date.now() ? `on ${st.screen.kind}` : ''}`}>
          {st.screen && st.screen.until > Date.now() ? st.screen.text : ' '}
        </pre>
      )}
      {def.kind === 'sabotagePanel' && <p className="muted tiny">Same light for every tap and press. Results are only in the /admin sabotage log.</p>}
      {st.lastError && <div className="pill bad">{st.lastError}</div>}
      <div className="rx mono">
        {st.rx.slice(0, 3).map((r, i) => (
          <div key={i}>← {r.text}</div>
        ))}
      </div>
    </div>
  );
}

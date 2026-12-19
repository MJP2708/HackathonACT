'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { PLAYER_COLORS, ROOM_NAMES, SABOTAGE_KINDS, SABOTAGE_LABEL, STATIONS, TASKS } from '@/shared/constants';
import type { AdminAction, AdminView, Settings } from '@/shared/views';
import { PinGate, usePin } from '@/client/PinGate';
import { useGameSocket, useTicker } from '@/client/useGameSocket';
import './admin.css';

export default function AdminPage() {
  const [pin, setPin] = usePin();
  const sock = useGameSocket<AdminView>(pin ? `role=admin&pin=${encodeURIComponent(pin)}` : null);
  if (!pin || sock.status === 'rejected') return <PinGate title="Game Master" error={sock.rejected} onPin={setPin} />;
  return <Admin sock={sock} logout={() => setPin(null)} />;
}

type Sock = ReturnType<typeof useGameSocket<AdminView>>;

function ago(now: number, t: number | null) {
  if (!t) return 'never';
  const s = Math.max(0, Math.round((now - t) / 1000));
  return s < 60 ? `${s}s ago` : `${Math.floor(s / 60)}m ago`;
}
const secs = (ms: number) => `${Math.max(0, Math.ceil(ms / 1000))}s`;

function Admin({ sock, logout }: { sock: Sock; logout: () => void }) {
  useTicker(500);
  const v = sock.view;
  const now = sock.serverNow();
  const [toast, setToast] = useState<string | null>(null);
  const [showRoles, setShowRoles] = useState(false);
  const run = async (a: AdminAction) => {
    const r = await sock.admin(a);
    setToast(r.ok ? null : `${a.a}: ${r.error}`);
    return r.ok;
  };
  if (!v) return <main className="admin muted">Connecting...</main>;

  return (
    <main className="admin">
      <header className="adm-head">
        <h1>Game Master</h1>
        <span className="pill phase">{v.phase}</span>
        <Live status={sock.status} ping={sock.ping} />
        <span className="pill">
          Code <b className="mono">{v.code}</b>
        </span>
        <button className="btn small" disabled={v.phase !== 'lobby'} onClick={() => run({ a: 'newCode' })}>
          New code
        </button>
        <div style={{ flex: 1 }} />
        <Link className="btn small" href="/tv" target="_blank">
          Open TV
        </Link>
        <Link className="btn small" href="/sim" target="_blank">
          Simulator
        </Link>
        <button className="btn small ghost" onClick={logout}>
          Lock
        </button>
      </header>
      {toast && (
        <div className="toast" onClick={() => setToast(null)}>
          {toast}
        </div>
      )}

      <div className="adm-grid">
        <GamePanel v={v} now={now} run={run} />
        <SabotagePanel v={v} now={now} run={run} />
        <AudioPanel v={v} run={run} />
        <PlayersPanel v={v} run={run} showRoles={showRoles} setShowRoles={setShowRoles} />
        <SettingsPanel v={v} run={run} />
        <StationsPanel v={v} now={now} run={run} />
        <LogPanel sock={sock} />
      </div>
    </main>
  );
}

function Live({ status, ping }: { status: string; ping: number | null }) {
  const live = status === 'live';
  return (
    <span className={`live ${live ? 'on' : ''}`}>
      <i />
      {live ? 'LIVE' : status.toUpperCase()}
      {live && ping !== null && <span className="mono"> {ping}ms</span>}
    </span>
  );
}

type Run = (a: AdminAction) => Promise<boolean>;

function GamePanel({ v, now, run }: { v: AdminView; now: number; run: Run }) {
  const [confirmReset, setConfirmReset] = useState(false);
  let timer = '';
  if (v.phase === 'roleReveal' && v.roleRevealEndsAt) timer = `Reveal ends in ${secs(v.roleRevealEndsAt - now)}`;
  if (v.meeting && v.phase === 'meeting') timer = `Discussion ends in ${secs(v.meeting.discussionEndsAt - now)}`;
  if (v.meeting && v.phase === 'voting') timer = v.meeting.reveal ? `Reveal ends in ${secs(v.meeting.reveal.endsAt - now)}` : `Voting ends in ${secs(v.meeting.votingEndsAt - now)}`;
  if (v.ejection) timer = `Ejection ends in ${secs(v.ejection.endsAt - now)}`;
  if (v.phase === 'playing') timer = now < v.emergencyReadyAt ? `Button ready in ${secs(v.emergencyReadyAt - now)}` : 'Emergency button ready';
  const pct = v.progress.total ? Math.round((v.progress.done / v.progress.total) * 100) : 0;
  return (
    <section className="panel game">
      <h2>Game</h2>
      <div className="row">
        <button className="btn green big" disabled={v.phase !== 'lobby'} onClick={() => run({ a: 'start' })}>
          Start game
        </button>
        <button className="btn" disabled={!['roleReveal', 'meeting', 'voting', 'ejection'].includes(v.phase)} onClick={() => run({ a: 'advance' })}>
          Skip timer
        </button>
        <button className="btn yellow" disabled={v.phase !== 'playing'} onClick={() => run({ a: 'forceMeeting' })}>
          Force meeting
        </button>
      </div>
      <p className="muted">{timer || ' '}</p>
      <div className="bar">
        <div style={{ width: `${pct}%` }} />
        <span>
          Tasks {v.progress.done}/{v.progress.total} ({pct}%)
        </span>
      </div>
      {v.meeting && (
        <div className="votes">
          <b>Live votes (GM only):</b>{' '}
          {Object.keys(v.liveVotes).length === 0
            ? 'none yet'
            : Object.entries(v.liveVotes)
                .map(([voter, t]) => `${v.players.find((p) => p.id === voter)?.name} → ${t === 'skip' ? 'skip' : v.players.find((p) => p.id === t)?.name}`)
                .join(' · ')}
        </div>
      )}
      {v.result && (
        <p>
          <b>{v.result.winner === 'crew' ? 'Crew' : 'Impostor'} won</b> ({v.result.reason})
        </p>
      )}
      <div className="row">
        <button className="btn small" disabled={v.phase === 'lobby' || v.phase === 'gameOver'} onClick={() => run({ a: 'endGame', winner: 'crew' })}>
          End: crew wins
        </button>
        <button className="btn small" disabled={v.phase === 'lobby' || v.phase === 'gameOver'} onClick={() => run({ a: 'endGame', winner: 'impostor' })}>
          End: impostor wins
        </button>
        {confirmReset ? (
          <>
            <button className="btn small red" onClick={() => run({ a: 'reset' }).then(() => setConfirmReset(false))}>
              Really reset to lobby
            </button>
            <button className="btn small ghost" onClick={() => setConfirmReset(false)}>
              Cancel
            </button>
          </>
        ) : (
          <button className="btn small red" onClick={() => setConfirmReset(true)}>
            Reset to lobby
          </button>
        )}
      </div>
    </section>
  );
}

function SabotagePanel({ v, now, run }: { v: AdminView; now: number; run: Run }) {
  const s = v.sabotage;
  const by = s ? (s.triggeredBy === 'admin' ? 'GM' : v.players.find((p) => p.id === s.triggeredBy)?.name) : null;
  return (
    <section className="panel">
      <h2>Sabotage</h2>
      {s ? (
        <div className="sab-active">
          <b>{SABOTAGE_LABEL[s.kind]}</b> active, by {by}
          {s.deadline && <> · {secs(s.deadline - now)} left</>}
          {s.code && (
            <div>
              Oxygen code: <b className="mono big-code">{s.code}</b>
            </div>
          )}
          {s.hands && (
            <div>
              Hands: A {s.hands.a ? 'held' : '-'} / B {s.hands.b ? 'held' : '-'}
            </div>
          )}
        </div>
      ) : (
        <p className="muted">{v.phase === 'playing' ? (now < v.sabotageReadyAt ? `Impostor can sabotage in ${secs(v.sabotageReadyAt - now)}` : 'Impostor can sabotage now') : 'Only while playing'}</p>
      )}
      <div className="row">
        {SABOTAGE_KINDS.map((k) => (
          <button key={k} className="btn red small" disabled={v.phase !== 'playing' || !!s} onClick={() => run({ a: 'sabotage', kind: k })}>
            {SABOTAGE_LABEL[k]}
          </button>
        ))}
        <button className="btn cyan small" disabled={!s} onClick={() => run({ a: 'clearSabotage' })}>
          Clear
        </button>
      </div>
    </section>
  );
}

function AudioPanel({ v, run }: { v: AdminView; run: Run }) {
  const [vol, setVol] = useState(v.audio.volume);
  useEffect(() => setVol(v.audio.volume), [v.audio.volume]);
  return (
    <section className="panel audio">
      <h2>TV audio</h2>
      <div className="row">
        <button className={`btn ${v.audio.muted ? 'red' : 'green'}`} onClick={() => run({ a: 'audio', muted: !v.audio.muted })}>
          {v.audio.muted ? 'Muted: tap to unmute' : 'Sound on: tap to mute'}
        </button>
      </div>
      <label className="vol">
        Volume {Math.round(vol * 100)}%
        <input type="range" min={0} max={1} step={0.05} value={vol} onChange={(e) => setVol(Number(e.target.value))} onPointerUp={() => run({ a: 'audio', volume: vol })} onKeyUp={() => run({ a: 'audio', volume: vol })} />
      </label>
      <p className="muted small">The TV must have been clicked once (&ldquo;Click to start&rdquo;) for sound to play.</p>
    </section>
  );
}

function PlayersPanel({ v, run, showRoles, setShowRoles }: { v: AdminView; run: Run; showRoles: boolean; setShowRoles: (b: boolean) => void }) {
  const [name, setName] = useState('');
  const [uid, setUid] = useState('');
  const lobby = v.phase === 'lobby';
  return (
    <section className="panel players">
      <div className="row space">
        <h2>
          Players ({v.players.length}/{PLAYER_COLORS.length})
        </h2>
        <label className="muted">
          <input type="checkbox" checked={showRoles} onChange={(e) => setShowRoles(e.target.checked)} /> Show roles
        </label>
      </div>
      <table>
        <thead>
          <tr>
            <th>Color</th>
            <th>Name</th>
            <th>Pass UID</th>
            <th>Phone</th>
            <th>Role</th>
            <th>Tasks</th>
            <th>State</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {v.players.map((p) => (
            <tr key={p.id} className={p.alive ? '' : 'dead'}>
              <td>
                <select value={p.color} disabled={!lobby} onChange={(e) => run({ a: 'updatePlayer', id: p.id, color: Number(e.target.value) })} style={{ background: PLAYER_COLORS[p.color].body, color: '#03040a', fontWeight: 700 }}>
                  {PLAYER_COLORS.map((c, i) => (
                    <option key={c.id} value={i}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </td>
              <td>
                <EditCell value={p.name} onSave={(x) => run({ a: 'updatePlayer', id: p.id, name: x })} />
              </td>
              <td>
                <EditCell value={p.uid ?? ''} placeholder="tap a pass..." mono onSave={(x) => run({ a: 'updatePlayer', id: p.id, uid: x || null })} />
              </td>
              <td>
                <span className={`dot ${p.connected ? 'on' : ''}`} title={p.connected ? 'phone connected' : 'no phone'} />
              </td>
              <td>{p.role ? showRoles ? <b className={p.role}>{p.role}</b> : <span className="muted">hidden</span> : '-'}</td>
              <td title={p.tasks.map((t) => `${TASKS[t.id].name}${t.done ? ' ✓' : ''}`).join(', ')}>
                {p.tasks.length ? `${p.tasks.filter((t) => t.done).length}/${p.tasks.length}${p.tasks[0]?.fake && showRoles ? ' fake' : ''}` : '-'}
              </td>
              <td>{p.alive ? 'alive' : p.deathPublic ? 'dead' : 'dead (unreported)'}</td>
              <td className="row tight">
                {!lobby && p.alive && (
                  <button className="btn small red" onClick={() => run({ a: 'markDead', id: p.id })}>
                    Mark dead
                  </button>
                )}
                {!lobby && !p.alive && (
                  <button className="btn small" onClick={() => run({ a: 'revive', id: p.id })}>
                    Revive
                  </button>
                )}
                {lobby && (
                  <button className="btn small ghost" onClick={() => run({ a: 'removePlayer', id: p.id })}>
                    Remove
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form
        className="row add"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run({ a: 'addPlayer', name, uid: uid || undefined })) {
            setName('');
            setUid('');
          }
        }}
      >
        <input type="text" placeholder="Name" value={name} maxLength={16} onChange={(e) => setName(e.target.value)} />
        <input type="text" placeholder="Pass UID (optional)" className="mono" value={uid} onChange={(e) => setUid(e.target.value)} />
        <button className="btn green" disabled={!lobby || !name.trim()}>
          Add player
        </button>
      </form>
      <p className="muted small">Players can also join from their phone with the room code. A GM-added name is claimed by the first phone that joins with it.</p>
    </section>
  );
}

function EditCell({ value, onSave, placeholder, mono }: { value: string; onSave: (v: string) => void; placeholder?: string; mono?: boolean }) {
  const [x, setX] = useState(value);
  useEffect(() => setX(value), [value]);
  return (
    <input
      type="text"
      className={mono ? 'mono' : ''}
      value={x}
      placeholder={placeholder}
      onChange={(e) => setX(e.target.value)}
      onBlur={() => x !== value && onSave(x)}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

const SETTING_FIELDS: { key: keyof Settings; label: string; unit?: string }[] = [
  { key: 'tasksPerPlayer', label: 'Tasks per player' },
  { key: 'impostorCount', label: 'Impostors' },
  { key: 'roleRevealSec', label: 'Role reveal', unit: 's' },
  { key: 'meetingSplashSec', label: 'Meeting splash', unit: 's' },
  { key: 'discussionSec', label: 'Discussion', unit: 's' },
  { key: 'votingSec', label: 'Voting', unit: 's' },
  { key: 'ejectionSec', label: 'Ejection screen', unit: 's' },
  { key: 'sabotageCooldownSec', label: 'Sabotage cooldown', unit: 's' },
  { key: 'criticalSabotageSec', label: 'Reactor/O2 countdown', unit: 's' },
  { key: 'emergencyCooldownSec', label: 'Button cooldown', unit: 's' },
];

function SettingsPanel({ v, run }: { v: AdminView; run: Run }) {
  const [draft, setDraft] = useState<Settings>(v.settings);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) setDraft(v.settings);
  }, [v.settings, dirty]);
  const set = (k: keyof Settings, val: number | boolean) => {
    setDraft((d) => ({ ...d, [k]: val }));
    setDirty(true);
  };
  return (
    <section className="panel settings">
      <h2>Settings</h2>
      <div className="settings-grid">
        {SETTING_FIELDS.map((f) => (
          <label key={f.key}>
            <span>
              {f.label}
              {f.unit ? ` (${f.unit})` : ''}
            </span>
            <input type="number" value={draft[f.key] as number} onChange={(e) => set(f.key, Number(e.target.value))} />
          </label>
        ))}
        <label className="check">
          <input type="checkbox" checked={draft.confirmEjects} onChange={(e) => set('confirmEjects', e.target.checked)} /> Reveal if ejected player was the Impostor
        </label>
        <label className="check">
          <input type="checkbox" checked={draft.anonymousVotes} onChange={(e) => set('anonymousVotes', e.target.checked)} /> Anonymous votes
        </label>
      </div>
      <div className="row">
        <button className="btn yellow" disabled={!dirty} onClick={async () => (await run({ a: 'settings', patch: draft })) && setDirty(false)}>
          Apply
        </button>
        <button
          className="btn ghost"
          disabled={!dirty}
          onClick={() => {
            setDraft(v.settings);
            setDirty(false);
          }}
        >
          Discard
        </button>
      </div>
    </section>
  );
}

function StationsPanel({ v, now, run }: { v: AdminView; now: number; run: Run }) {
  const online = STATIONS.filter((s) => v.stations[s.id].online).length;
  return (
    <section className="panel stations">
      <h2>
        Stations {online}/{STATIONS.length} online
      </h2>
      <table>
        <thead>
          <tr>
            <th>Station</th>
            <th>Room</th>
            <th>Status</th>
            <th>Link</th>
            <th>Last seen</th>
            <th>FW</th>
            <th>Seq</th>
            <th>Msgs</th>
            <th>RSSI</th>
            <th>Lock</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {STATIONS.map((d) => {
            const s = v.stations[d.id];
            return (
              <tr key={d.id}>
                <td>
                  <b>{d.label}</b>
                  <div className="mono muted tiny">{d.id}</div>
                </td>
                <td>{ROOM_NAMES[d.room]}</td>
                <td>
                  <span className={`pill ${s.kicked ? 'warn' : s.online ? 'ok' : 'bad'}`}>{s.kicked ? 'kicked' : s.online ? 'online' : 'offline'}</span>
                </td>
                <td>{s.via ?? '-'}</td>
                <td>{ago(now, s.lastSeen)}</td>
                <td className="mono">{s.fw ?? '-'}</td>
                <td className="mono">{s.lastSeq ?? '-'}</td>
                <td className="mono">{s.messages}</td>
                <td className="mono">{s.rssi ?? '-'}</td>
                <td>{s.locked ? 'locked' : 'open'}</td>
                <td>
                  {s.kicked ? (
                    <button className="btn small" onClick={() => run({ a: 'unkickStation', id: d.id })}>
                      Allow
                    </button>
                  ) : (
                    <button className="btn small ghost" onClick={() => run({ a: 'kickStation', id: d.id })}>
                      Kick
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="muted small">
        Clients: {v.clients.tv} TV · {v.clients.players} phones · {v.clients.admin} admin · {v.clients.stations} station sockets. Persistence:{' '}
        {v.persistence.enabled ? (
          <>
            {v.persistence.lastError ? <b className="err-text">Neon unreachable ({v.persistence.lastError})</b> : 'Neon OK'} · {v.persistence.written} written · {v.persistence.queued} queued
            {v.persistence.dropped ? ` · ${v.persistence.dropped} dropped` : ''}
          </>
        ) : (
          'off (no DATABASE_URL)'
        )}
      </p>
    </section>
  );
}

function LogPanel({ sock }: { sock: Sock }) {
  const [filter, setFilter] = useState('');
  const logs = [...sock.logs].reverse().filter((l) => !filter || l.text.toLowerCase().includes(filter.toLowerCase()) || l.type.includes(filter));
  return (
    <section className="panel log">
      <div className="row space">
        <h2>Event log</h2>
        <input type="text" placeholder="filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="log-list mono">
        {logs.map((l) => (
          <div key={l.seq} className={`log-${l.type}`}>
            <span className="muted">{new Date(l.at).toLocaleTimeString()}</span> {l.text}
          </div>
        ))}
      </div>
    </section>
  );
}


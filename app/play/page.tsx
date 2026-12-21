'use client';
// Hidden dev fallback: phone client for one player. Off unless the GM enables
// "allow /play phone clients" in /admin settings. The real game uses RFID passes + stations.
import { useEffect, useState } from 'react';
import { PLAYER_COLORS, ROOM_NAMES, SABOTAGE_KINDS, SABOTAGE_LABEL } from '@/shared/constants';
import type { PlayerView, PublicPlayer } from '@/shared/views';
import { Crewmate, Glyph } from '@/client/art';
import { useGameSocket, useTicker } from '@/client/useGameSocket';
import './play.css';

const TOKEN_KEY = 'sm_token';

export default function PlayPage() {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    try {
      setToken(localStorage.getItem(TOKEN_KEY));
    } catch {
      setToken(null);
    }
  }, []);
  if (token === undefined) return null;
  if (!token)
    return (
      <Join
        onJoined={(t) => {
          try {
            localStorage.setItem(TOKEN_KEY, t);
          } catch {
            /* private mode: token lives in memory only */
          }
          setToken(t);
        }}
      />
    );
  return (
    <Player
      token={token}
      onLeave={() => {
        try {
          localStorage.removeItem(TOKEN_KEY);
        } catch {}
        setToken(null);
      }}
    />
  );
}

const JOIN_ERRORS: Record<string, string> = {
  'phones-disabled': 'Phones are switched off for this game. Use your pass at the stations.',
  'wrong-code': 'That room code is wrong. Ask the Game Master.',
  'name-taken': 'Someone already has that name.',
  'lobby-full': 'The ship is full.',
  'game-in-progress': 'A game is running. Wait for the next one.',
  'name-required': 'Type your name.',
};

function Join({ onJoined }: { onJoined: (token: string) => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setCode(new URLSearchParams(location.search).get('code')?.toUpperCase() ?? '');
  }, []);
  return (
    <main className="play">
      <form
        className="join"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr(null);
          try {
            const r = await fetch('/api/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name }) }).then(
              (x) => x.json() as Promise<{ ok: boolean; token?: string; error?: string }>,
            );
            if (r.ok && r.token) onJoined(r.token);
            else setErr(JOIN_ERRORS[r.error ?? ''] ?? r.error ?? 'Could not join');
          } catch {
            setErr('Cannot reach the ship. Are you on the game Wi-Fi?');
          } finally {
            setBusy(false);
          }
        }}
      >
        <Crewmate color={0} size={90} />
        <h1>Space Mission</h1>
        <label>Room code</label>
        <input type="text" className="code-input" maxLength={4} autoCapitalize="characters" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
        <label>Your name</label>
        <input type="text" maxLength={16} autoComplete="nickname" value={name} onChange={(e) => setName(e.target.value)} />
        {err && <div className="err">{err}</div>}
        <button className="btn yellow big" disabled={busy || code.length !== 4 || !name.trim()}>
          Board the ship
        </button>
      </form>
    </main>
  );
}

function Player({ token, onLeave }: { token: string; onLeave: () => void }) {
  const sock = useGameSocket<PlayerView>(`role=player&token=${encodeURIComponent(token)}`);
  useTicker(250);
  const v = sock.view;
  const now = sock.serverNow();
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (sock.status === 'rejected') onLeave();
  }, [sock.status, onLeave]);

  if (!v)
    return (
      <main className="play center">
        <div className="muted">{sock.status === 'offline' ? 'Reconnecting...' : 'Connecting...'}</div>
      </main>
    );

  const act = async (a: Parameters<typeof sock.player>[0]) => {
    const r = await sock.player(a);
    setMsg(r.ok ? null : (r.error ?? 'error'));
    if (navigator.vibrate) navigator.vibrate(r.ok ? 30 : [60, 40, 60]);
  };

  const me = v.me;
  const color = PLAYER_COLORS[me.color];
  return (
    <main className={`play phase-${v.phase} ${me.alive ? '' : 'ghost'}`}>
      <header className="me" style={{ borderColor: color.body }}>
        <Crewmate color={me.color} size={54} dead={!me.alive} shadow={false} />
        <div className="me-name">{me.name}</div>
        <span className={`conn ${sock.status === 'live' ? 'ok' : ''}`} />
      </header>
      {sock.status !== 'live' && <div className="banner warn">Reconnecting...</div>}
      {msg && (
        <div className="banner bad" onClick={() => setMsg(null)}>
          {msg}
        </div>
      )}
      {v.sabotage && v.phase === 'playing' && (
        <div className="banner alarm">
          {SABOTAGE_LABEL[v.sabotage.kind]} sabotaged! Fix in {ROOM_NAMES[v.sabotage.room]}
          {v.sabotage.deadline ? ` · ${Math.max(0, Math.ceil((v.sabotage.deadline - now) / 1000))}s` : ''}
        </div>
      )}

      {v.phase === 'lobby' && (
        <section className="card center">
          <Crewmate color={me.color} size={140} />
          <h2>You&apos;re aboard!</h2>
          <p className="muted">Look at the TV. The game master will start soon.</p>
          <button className="btn ghost small" onClick={onLeave}>
            Leave
          </button>
        </section>
      )}

      {v.phase !== 'lobby' && me.role && <RoleCard v={v} autoOpen={v.phase === 'roleReveal'} />}

      {v.phase === 'playing' && <PlayingPanel v={v} now={now} act={act} />}
      {(v.phase === 'meeting' || v.phase === 'voting') && <VotePanel v={v} now={now} act={act} />}
      {v.phase === 'ejection' && v.ejection && (
        <section className="card center">
          <h2>{v.ejection.playerId ? `${name(v.players, v.ejection.playerId)} was ejected` : 'No one was ejected'}</h2>
          <p className="muted">Watch the TV</p>
        </section>
      )}
      {v.phase === 'gameOver' && v.result && <GameOverCard v={v} />}
    </main>
  );
}

function name(players: PublicPlayer[], id: string) {
  return players.find((p) => p.id === id)?.name ?? '?';
}

/** Hold to reveal, so people around you can't read it. */
function RoleCard({ v, autoOpen }: { v: PlayerView; autoOpen: boolean }) {
  const [held, setHeld] = useState(false);
  const imp = v.me.role === 'impostor';
  const show = held;
  return (
    <section
      className={`role ${show ? (imp ? 'imp' : 'crew') : 'hidden'} ${autoOpen ? 'pulse' : ''}`}
      onPointerDown={() => setHeld(true)}
      onPointerUp={() => setHeld(false)}
      onPointerLeave={() => setHeld(false)}
      onPointerCancel={() => setHeld(false)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {show ? (
        <>
          <div className="role-title">{imp ? 'IMPOSTOR' : 'CREWMATE'}</div>
          <div className="role-sub">
            {imp
              ? v.fellowImpostors.length
                ? `With: ${v.fellowImpostors.map((id) => name(v.players, id)).join(', ')}`
                : 'Tag the crew without getting caught. Your tasks are fake: blend in. Sabotage from Actions.'
              : 'Do your tasks and find the Impostor.'}
          </div>
        </>
      ) : (
        <>
          <div className="role-title">Hold to see your role</div>
          <div className="role-sub">Cover your screen</div>
        </>
      )}
    </section>
  );
}

function PlayingPanel({ v, now, act }: { v: PlayerView; now: number; act: (a: never) => void }) {
  const [confirmDead, setConfirmDead] = useState(false);
  const [open, setOpen] = useState(false);
  const imp = v.me.role === 'impostor';
  const sc = v.sabotageControl;
  return (
    <>
      {!v.me.alive && <div className="banner ghostly">You are a ghost. Keep doing tasks. You can&apos;t vote.</div>}
      <section className="card">
        <h3>Your tasks</h3>
        <ul className="tasks">
          {v.me.tasks.map((t) => (
            <li key={t.id} className={t.done ? 'done' : ''}>
              <span className="tick">{t.done ? <Glyph kind="check" size={22} color="#03040a" /> : null}</span>
              <span className="t-name">{t.name}</span>
              <span className="t-room">{ROOM_NAMES[t.room]}</span>
            </li>
          ))}
        </ul>
        <p className="muted small">Tap your pass on the station in that room.</p>
      </section>
      {v.progress && (
        <section className="card">
          <h3>Crew progress</h3>
          <div className="mini-bar">
            <div style={{ width: `${v.progress.total ? (v.progress.done / v.progress.total) * 100 : 0}%` }} />
          </div>
        </section>
      )}
      {/* Same-looking collapsed card for everyone, so a glance at a phone reveals nothing. */}
      <section className="card actions">
        <button className="actions-toggle" onClick={() => setOpen((o) => !o)}>
          <span>Actions</span>
          <span className="muted">{open ? 'Close' : 'Tap to open, cover your screen'}</span>
        </button>
        {open && imp && sc && (
          <div className="actions-body">
            <div className="sab-grid">
              {SABOTAGE_KINDS.map((k) => (
                <button key={k} className="btn red" disabled={!sc.canTrigger} onClick={() => act({ a: 'sabotage', kind: k } as never)}>
                  {SABOTAGE_LABEL[k]}
                </button>
              ))}
            </div>
            <p className="muted small">{v.sabotage ? 'A sabotage is active.' : sc.canTrigger ? 'Sabotage ready.' : `Sabotage ready in ${Math.max(0, Math.ceil((sc.readyAt - now) / 1000))}s`}</p>
          </div>
        )}
        {open && !imp && v.me.alive && (
          <div className="actions-body">
            {confirmDead ? (
              <div className="dead-confirm">
                <p>Were you tagged by the Impostor?</p>
                <button className="btn red big" onClick={() => act({ a: 'iDied' } as never)}>
                  Yes, I&apos;m dead
                </button>
                <button className="btn ghost" onClick={() => setConfirmDead(false)}>
                  No, go back
                </button>
              </div>
            ) : (
              <button className="btn" style={{ width: '100%' }} onClick={() => setConfirmDead(true)}>
                I was tagged
              </button>
            )}
          </div>
        )}
        {open && !imp && !v.me.alive && <p className="muted small">Ghosts have no actions. Keep doing tasks.</p>}
      </section>
    </>
  );
}

function VotePanel({ v, now, act }: { v: PlayerView; now: number; act: (a: never) => void }) {
  const [sel, setSel] = useState<string | null>(null);
  const m = v.meeting!;
  const voting = v.phase === 'voting' && !m.reveal;
  const timer = v.phase === 'meeting' ? `Voting opens in ${Math.max(0, Math.ceil((m.discussionEndsAt - now) / 1000))}s` : voting ? `Voting ends in ${Math.max(0, Math.ceil((m.votingEndsAt - now) / 1000))}s` : 'Votes are in. Watch the TV.';
  return (
    <section className="card">
      <h3>{m.reason === 'body' ? 'Dead body reported' : 'Emergency meeting'}</h3>
      <p className="timer">{timer}</p>
      {!v.me.alive && <p className="muted">Ghosts can&apos;t vote.</p>}
      {v.me.votedFor && <p className="voted-msg">You voted {v.me.votedFor === 'skip' ? 'to skip' : `for ${name(v.players, v.me.votedFor)}`}.</p>}
      <div className="vote-list">
        {v.players.map((p) => (
          <button
            key={p.id}
            className={`vote-btn ${sel === p.id ? 'sel' : ''} ${p.alive ? '' : 'dead'}`}
            disabled={!v.me.canVote || !p.alive}
            onClick={() => setSel(p.id)}
          >
            <Crewmate color={p.color} size={34} dead={!p.alive} shadow={false} />
            <span>{p.name}</span>
            {m.votedIds.includes(p.id) && <span className="pill warn">voted</span>}
          </button>
        ))}
        <button className={`vote-btn skip ${sel === 'skip' ? 'sel' : ''}`} disabled={!v.me.canVote} onClick={() => setSel('skip')}>
          Skip vote
        </button>
      </div>
      {v.me.canVote && (
        <button className="btn yellow big confirm" disabled={!sel} onClick={() => sel && act({ a: 'vote', target: sel } as never)}>
          {sel ? `Confirm: ${sel === 'skip' ? 'Skip' : name(v.players, sel)}` : 'Pick someone'}
        </button>
      )}
    </section>
  );
}

function GameOverCard({ v }: { v: PlayerView }) {
  const r = v.result!;
  const won = v.me.role === r.winner;
  return (
    <section className={`card center gameover ${won ? 'won' : 'lost'}`}>
      <h2 className="go-title">{won ? 'VICTORY' : 'DEFEAT'}</h2>
      <p>{r.winner === 'crew' ? 'The crew wins' : 'The Impostor wins'}</p>
      <div className="go-roles">
        {v.players.map((p) => (
          <div key={p.id} className={`go-role ${r.roles[p.id]}`}>
            <Crewmate color={p.color} size={36} shadow={false} />
            <span>{p.name}</span>
            <b>{r.roles[p.id] === 'impostor' ? 'Impostor' : 'Crew'}</b>
          </div>
        ))}
      </div>
    </section>
  );
}

// Projections from authoritative state to what each channel may see.
// SECURITY: projectTv must never include roles (before game over), task assignments,
// UIDs, tokens, live votes, or who triggered a sabotage. tests/leak.test.ts enforces this.
import { SABOTAGE_ROOM, STATIONS, TASKS } from '../shared/constants';
import type {
  AdminView,
  PersistenceStatus,
  PlayerView,
  PublicEjection,
  PublicMeeting,
  PublicPlayer,
  PublicResult,
  PublicSabotage,
  TvView,
} from '../shared/views';
import type { GameEngine, PlayerState } from './engine';

export interface ProjectionCtx {
  now: number;
  joinUrl: string;
  persistence: PersistenceStatus;
  clients: AdminView['clients'];
}

function publicPlayers(e: GameEngine): PublicPlayer[] {
  return e.s.players.map((p) => ({ id: p.id, name: p.name, color: p.color, alive: p.alive || !p.deathPublic }));
}

function publicSabotage(e: GameEngine, now: number): PublicSabotage | null {
  const sab = e.s.sabotage;
  if (!sab) return null;
  return { kind: sab.kind, room: SABOTAGE_ROOM[sab.kind], startedAt: sab.startedAt, deadline: sab.deadline, hands: e.reactorHands(now) };
}

function publicMeeting(e: GameEngine): PublicMeeting | null {
  const m = e.s.meeting;
  if (!m) return null;
  const r = m.resolved;
  return {
    no: m.no,
    reason: m.reason,
    callerId: m.callerId,
    bodyIds: [...m.bodyIds],
    splashEndsAt: m.splashEndsAt,
    discussionEndsAt: m.discussionEndsAt,
    votingEndsAt: m.votingEndsAt,
    votedIds: Object.keys(m.votes),
    reveal: r
      ? {
          votes: e.s.settings.anonymousVotes ? [] : Object.entries(m.votes).map(([voterId, target]) => ({ voterId, target })),
          tally: { ...r.tally },
          endsAt: r.revealEndsAt,
        }
      : null,
  };
}

function publicEjection(e: GameEngine): PublicEjection | null {
  const ej = e.s.ejection;
  if (!ej) return null;
  const confirm = e.s.settings.confirmEjects;
  return {
    playerId: ej.playerId,
    outcome: ej.outcome,
    wasImpostor: confirm && ej.playerId ? ej.wasImpostor : null,
    remainingImpostors: confirm ? ej.remainingImpostors : null,
    endsAt: ej.endsAt,
  };
}

function publicResult(e: GameEngine): PublicResult | null {
  if (e.s.phase !== 'gameOver' || !e.s.result) return null;
  const roles: PublicResult['roles'] = {};
  for (const p of e.s.players) if (p.role) roles[p.id] = p.role;
  return { winner: e.s.result.winner, reason: e.s.result.reason, roles };
}

function publicProgress(e: GameEngine) {
  // Comms down: nobody sees the bar (matches the TV static).
  if (e.s.sabotage?.kind === 'comms') return null;
  if (e.s.phase === 'lobby') return null;
  return e.taskTotals();
}

export function projectTv(e: GameEngine, ctx: Pick<ProjectionCtx, 'now'>): TvView {
  const s = e.s;
  const players = publicPlayers(e);
  return {
    phase: s.phase,
    players,
    roleChecked: s.players.filter((p) => p.roleChecked).map((p) => p.id),
    aliveCount: players.filter((p) => p.alive).length,
    progress: publicProgress(e),
    stations: Object.fromEntries(STATIONS.map((d) => [d.id, { online: e.isStationOnline(d.id, ctx.now) }])),
    roomFlash: { ...s.roomFlash },
    roleRevealEndsAt: s.roleRevealEndsAt,
    emergencyReadyAt: s.emergencyReadyAt,
    sabotage: publicSabotage(e, ctx.now),
    meeting: publicMeeting(e),
    ejection: publicEjection(e),
    result: publicResult(e),
    settings: {
      tasksPerPlayer: s.settings.tasksPerPlayer,
      impostorCount: s.settings.impostorCount,
      discussionSec: s.settings.discussionSec,
      votingSec: s.settings.votingSec,
      confirmEjects: s.settings.confirmEjects,
      anonymousVotes: s.settings.anonymousVotes,
    },
    audio: { ...s.audio },
  };
}

export function projectPlayer(e: GameEngine, p: PlayerState, ctx: Pick<ProjectionCtx, 'now'>): PlayerView {
  const s = e.s;
  const isImp = p.role === 'impostor';
  const m = s.meeting;
  return {
    phase: s.phase,
    code: s.code,
    me: {
      id: p.id,
      name: p.name,
      color: p.color,
      alive: p.alive,
      role: s.phase === 'lobby' ? null : p.role,
      tasks: p.tasks.map((t) => ({ id: t.id, name: TASKS[t.id].name, room: TASKS[t.id].room, done: t.done, fake: t.fake })),
      votedFor: m?.votes[p.id] ?? null,
      canVote: s.phase === 'voting' && !!m && !m.resolved && p.alive && m.votes[p.id] === undefined,
    },
    fellowImpostors: isImp ? s.players.filter((o) => o.role === 'impostor' && o.id !== p.id).map((o) => o.id) : [],
    sabotageControl: isImp
      ? { readyAt: s.sabotageReadyAt, canTrigger: s.phase === 'playing' && !s.sabotage && ctx.now >= s.sabotageReadyAt }
      : null,
    players: publicPlayers(e),
    progress: publicProgress(e),
    sabotage: publicSabotage(e, ctx.now),
    meeting: publicMeeting(e),
    ejection: publicEjection(e),
    result: publicResult(e),
    roleRevealEndsAt: s.roleRevealEndsAt,
  };
}

export function projectAdmin(e: GameEngine, ctx: ProjectionCtx): AdminView {
  const s = e.s;
  const m = s.meeting;
  return {
    phase: s.phase,
    gameId: s.gameId,
    code: s.code,
    joinUrl: ctx.joinUrl,
    players: s.players.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      uid: p.uid,
      role: p.role,
      alive: p.alive,
      deathPublic: p.deathPublic,
      connected: p.connected > 0,
      tasks: p.tasks.map((t) => ({ id: t.id, done: t.done, fake: t.fake })),
      votedFor: m?.votes[p.id] ?? null,
    })),
    progress: e.taskTotals(),
    stations: Object.fromEntries(
      STATIONS.map((d) => {
        const st = s.stations[d.id];
        return [
          d.id,
          {
            id: d.id,
            online: e.isStationOnline(d.id, ctx.now),
            via: st.via,
            lastSeen: st.lastSeen,
            fw: st.fw,
            lastSeq: st.lastSeq,
            kicked: st.kicked,
            locked: e.stationLocked(d.id, ctx.now),
            rssi: st.rssi,
            messages: st.messages,
          },
        ];
      }),
    ),
    sabotage: s.sabotage ? { ...publicSabotage(e, ctx.now)!, triggeredBy: s.sabotage.triggeredBy, code: s.sabotage.code } : null,
    sabotageReadyAt: s.sabotageReadyAt,
    emergencyReadyAt: s.emergencyReadyAt,
    meeting: publicMeeting(e),
    liveVotes: m ? { ...m.votes } : {},
    ejection: publicEjection(e),
    result: s.result ? { ...publicResult(e)!, at: s.result.at } : null,
    roleRevealEndsAt: s.roleRevealEndsAt,
    roleChecked: s.players.filter((p) => p.roleChecked).map((p) => p.id),
    settings: { ...s.settings },
    audio: { ...s.audio },
    persistence: ctx.persistence,
    clients: ctx.clients,
  };
}

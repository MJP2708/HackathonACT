'use client';
// One-click scripted demo and chaos mode. Station events go through the simulated station
// sockets; player-only actions (votes, sabotage, "I died") go through admin `actAs`.
import { TASKS } from '@/shared/constants';
import type { AdminAction, AdminView, Settings } from '@/shared/views';
import type { SimFleet } from './simFleet';

export interface DemoCtx {
  admin: (a: AdminAction) => Promise<{ ok: boolean; error?: string }>;
  view: () => AdminView | null;
  serverNow: () => number;
  fleet: SimFleet;
  log: (line: string) => void;
  signal: AbortSignal;
}

const DEMO_PLAYERS = ['Ava', 'Ben', 'Cleo', 'Dev', 'Eli', 'Finn', 'Gia', 'Hugo'];
const DEMO_SETTINGS: Partial<Settings> = {
  tasksPerPlayer: 3,
  impostorCount: 1,
  roleRevealSec: 5,
  meetingSplashSec: 3.5,
  discussionSec: 6,
  votingSec: 15,
  ejectionSec: 9,
  sabotageCooldownSec: 4,
  criticalSabotageSec: 45,
  emergencyCooldownSec: 2,
  confirmEjects: true,
  anonymousVotes: false,
};

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new Error('aborted'));
    });
  });
}

async function waitFor(ctx: DemoCtx, label: string, pred: (v: AdminView) => boolean, timeoutMs = 120_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = ctx.view();
    if (v && pred(v)) return v;
    await sleep(100, ctx.signal);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function must(ctx: DemoCtx, a: AdminAction) {
  const r = await ctx.admin(a);
  if (!r.ok) throw new Error(`${a.a} failed: ${r.error}`);
}

async function doTask(ctx: DemoCtx, playerId: string) {
  const v = ctx.view()!;
  const p = v.players.find((x) => x.id === playerId)!;
  const t = p.tasks.find((x) => !x.done);
  if (!t) return false;
  const station = ctx.fleet.get(TASKS[t.id].stationId);
  ctx.log(`${p.name} taps pass at ${station.def.label}`);
  for (const pct of [30, 65]) {
    await station.send({ type: 'taskProgress', playerId: p.uid!, pct });
    await sleep(350, ctx.signal);
  }
  await station.send({ type: 'taskComplete', playerId: p.uid!, taskId: t.id });
  await sleep(900, ctx.signal);
  return true;
}

async function sabotage(ctx: DemoCtx, impostorId: string, kind: 'lights' | 'comms' | 'reactor' | 'oxygen') {
  await waitFor(ctx, 'sabotage cooldown', (v) => v.phase === 'playing' && !v.sabotage && ctx.serverNow() >= v.sabotageReadyAt);
  ctx.log(`Impostor sabotages ${kind} from their phone`);
  await must(ctx, { a: 'actAs', playerId: impostorId, action: { a: 'sabotage', kind } });
}

async function holdReactor(ctx: DemoCtx) {
  const a = ctx.fleet.get('reactor-hand-a');
  const b = ctx.fleet.get('reactor-hand-b');
  ctx.log('One player holds Reactor Hand A...');
  for (let i = 0; i < 6; i++) {
    await a.send({ type: 'sabotageFixed', kind: 'reactor' });
    await sleep(400, ctx.signal);
  }
  ctx.log('...a second player holds Hand B at the same time');
  for (let i = 0; i < 4 && ctx.view()?.sabotage; i++) {
    await a.send({ type: 'sabotageFixed', kind: 'reactor' });
    await b.send({ type: 'sabotageFixed', kind: 'reactor' });
    await sleep(400, ctx.signal);
  }
}

async function voteRound(ctx: DemoCtx, choose: (voterId: string) => string) {
  await waitFor(ctx, 'voting', (v) => v.phase === 'voting');
  const voters = ctx.view()!.players.filter((p) => p.alive);
  for (const p of voters) {
    await sleep(900, ctx.signal);
    const target = choose(p.id);
    ctx.log(`${p.name} votes`);
    await must(ctx, { a: 'actAs', playerId: p.id, action: { a: 'vote', target } });
  }
}

export async function runDemo(ctx: DemoCtx) {
  const before = ctx.view()?.settings;
  ctx.log('Resetting game and registering 8 demo players');
  await must(ctx, { a: 'reset' });
  for (const p of ctx.view()!.players) await must(ctx, { a: 'removePlayer', id: p.id });
  for (const [i, name] of DEMO_PLAYERS.entries()) await must(ctx, { a: 'addPlayer', name, uid: `D3M0${String(i + 1).padStart(2, '0')}` });
  await must(ctx, { a: 'settings', patch: DEMO_SETTINGS });
  ctx.log('Bringing all 12 simulated stations online');
  ctx.fleet.connectAll();
  await sleep(2500, ctx.signal);

  await must(ctx, { a: 'start' });
  ctx.log('Roles assigned. Players check their phones.');
  const v = await waitFor(ctx, 'playing', (x) => x.phase === 'playing');
  const imp = v.players.find((p) => p.role === 'impostor')!;
  const crew = v.players.filter((p) => p.role === 'crew');
  ctx.log(`(secret) Impostor is ${imp.name}`);

  for (const p of crew.slice(0, 5)) await doTask(ctx, p.id);

  await sabotage(ctx, imp.id, 'lights');
  await sleep(6000, ctx.signal);
  ctx.log('Someone fixes the lights panel in Electrical');
  await ctx.fleet.get('electrical-lights').send({ type: 'sabotageFixed', kind: 'lights' });
  await sleep(1500, ctx.signal);

  for (const p of crew.slice(2, 5)) await doTask(ctx, p.id);

  await sabotage(ctx, imp.id, 'comms');
  await sleep(5000, ctx.signal);
  ctx.log('Comms panel fixed');
  await ctx.fleet.get('comms-panel').send({ type: 'sabotageFixed', kind: 'comms' });
  await sleep(1500, ctx.signal);

  const victim = crew[0];
  ctx.log(`${imp.name} tags ${victim.name}. ${victim.name} taps "I was killed" on their phone.`);
  await must(ctx, { a: 'actAs', playerId: victim.id, action: { a: 'iDied' } });
  await sleep(3000, ctx.signal);
  ctx.log(`${crew[1].name} finds the body and reports it at the Cafeteria`);
  await ctx.fleet.get('cafeteria-button').send({ type: 'reportBody', playerId: crew[1].uid! });

  // Meeting 1: a tie, so no one is ejected.
  const suspect = crew[2];
  const plan = new Map<string, string>([
    [imp.id, suspect.id],
    [crew[1].id, suspect.id],
    [crew[3].id, suspect.id],
    [crew[4].id, 'skip'],
    [crew[5].id, 'skip'],
    [crew[6]?.id ?? '', 'skip'],
    [suspect.id, imp.id],
  ]);
  await voteRound(ctx, (id) => plan.get(id) ?? 'skip');
  ctx.log('Votes are in. Reveal, then ejection screen.');
  await waitFor(ctx, 'back to playing', (x) => x.phase === 'playing');

  await sabotage(ctx, imp.id, 'reactor');
  await sleep(7000, ctx.signal);
  await holdReactor(ctx);
  await sleep(1500, ctx.signal);

  for (const p of crew.slice(1, 6)) await doTask(ctx, p.id);

  await waitFor(ctx, 'button ready', (x) => x.phase === 'playing' && !x.sabotage && ctx.serverNow() >= x.emergencyReadyAt);
  ctx.log(`${crew[3].name} slams the Emergency Meeting button`);
  await ctx.fleet.get('cafeteria-button').send({ type: 'emergencyButton', playerId: crew[3].uid! });

  // Meeting 2: everyone votes the impostor out.
  await voteRound(ctx, (id) => (id === imp.id ? crew[3].id : imp.id));
  await waitFor(ctx, 'game over', (x) => x.phase === 'gameOver', 60_000);
  ctx.log('Game over: Crew victory. Roles revealed on the TV.');
  if (before) {
    await sleep(500, ctx.signal);
    await ctx.admin({ a: 'settings', patch: before });
    ctx.log('Restored your previous settings.');
  }
}

/** Fires random but schema-valid events until aborted. */
export async function runChaos(ctx: DemoCtx) {
  const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
  ctx.fleet.connectAll();
  while (!ctx.signal.aborted) {
    await sleep(500 + Math.random() * 900, ctx.signal);
    const v = ctx.view();
    if (!v) continue;
    const roll = Math.random();
    try {
      if (v.phase === 'playing') {
        if (v.sabotage && roll < 0.25) {
          ctx.log(`chaos: fix ${v.sabotage.kind}`);
          if (v.sabotage.kind === 'reactor') {
            await ctx.fleet.get('reactor-hand-a').send({ type: 'sabotageFixed', kind: 'reactor' });
            await ctx.fleet.get('reactor-hand-b').send({ type: 'sabotageFixed', kind: 'reactor' });
          } else {
            const st = { lights: 'electrical-lights', comms: 'comms-panel', oxygen: 'admin-oxygen' }[v.sabotage.kind];
            await ctx.fleet.get(st).send({ type: 'sabotageFixed', kind: v.sabotage.kind });
          }
        } else if (!v.sabotage && roll < 0.08 && ctx.serverNow() >= v.sabotageReadyAt) {
          const imp = v.players.find((p) => p.role === 'impostor' && p.alive);
          const kind = pick(['lights', 'comms', 'reactor', 'oxygen'] as const);
          if (imp) {
            ctx.log(`chaos: sabotage ${kind}`);
            await ctx.admin({ a: 'actAs', playerId: imp.id, action: { a: 'sabotage', kind } });
          }
        } else if (roll < 0.11) {
          ctx.log('chaos: emergency button');
          await ctx.fleet.get('cafeteria-button').send({ type: 'emergencyButton' });
        } else if (roll < 0.2) {
          // A random pass at a random task station (often "not your task").
          const p = pick(v.players);
          const st = pick(ctx.fleet.stations.filter((s) => s.def.kind === 'task'));
          if (p?.uid) await st.send({ type: 'taskComplete', playerId: p.uid, taskId: st.def.taskId! });
        } else {
          const p = pick(v.players.filter((x) => x.role === 'crew' && x.tasks.some((t) => !t.done)));
          if (p) await doTask(ctx, p.id);
        }
      } else if (v.phase === 'voting' && !v.meeting?.reveal) {
        const voter = pick(v.players.filter((p) => p.alive && !v.liveVotes[p.id]));
        if (voter) {
          const target = roll < 0.3 ? 'skip' : (pick(v.players.filter((p) => p.alive))?.id ?? 'skip');
          await ctx.admin({ a: 'actAs', playerId: voter.id, action: { a: 'vote', target } });
        }
      } else if (v.phase === 'meeting' && roll < 0.3) {
        await ctx.admin({ a: 'advance' });
      }
    } catch (e) {
      if (ctx.signal.aborted) return;
      ctx.log(`chaos error: ${(e as Error).message}`);
    }
  }
}

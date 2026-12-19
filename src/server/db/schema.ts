// Neon Postgres schema (persistence only; the live game state is in server memory).
import { bigserial, boolean, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

export const games = pgTable('games', {
  id: uuid('id').primaryKey(),
  code: text('code').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  winner: text('winner'),
  reason: text('reason'),
  settings: jsonb('settings').notNull(),
});

export const players = pgTable(
  'players',
  {
    gameId: uuid('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
    playerId: text('player_id').notNull(),
    name: text('name').notNull(),
    color: integer('color').notNull(),
    uid: text('uid'),
    role: text('role'),
    alive: boolean('alive').notNull().default(true),
  },
  (t) => [primaryKey({ columns: [t.gameId, t.playerId] })],
);

/** Append-only event log. (boot_id, seq) makes retried batches idempotent. */
export const events = pgTable(
  'events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    bootId: text('boot_id').notNull(),
    seq: integer('seq').notNull(),
    gameId: uuid('game_id'),
    type: text('type').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull(),
    text: text('text').notNull(),
    data: jsonb('data').notNull(),
  },
  (t) => [uniqueIndex('events_boot_seq').on(t.bootId, t.seq)],
);

export const votes = pgTable(
  'votes',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    gameId: uuid('game_id').notNull().references(() => games.id, { onDelete: 'cascade' }),
    meetingNo: integer('meeting_no').notNull(),
    voterId: text('voter_id').notNull(),
    target: text('target').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex('votes_unique').on(t.gameId, t.meetingNo, t.voterId)],
);

/** Idempotent DDL run at startup so event day needs no migration step. Mirrors the tables above. */
export const DDL = [
  `CREATE TABLE IF NOT EXISTS games (id uuid PRIMARY KEY, code text NOT NULL, started_at timestamptz NOT NULL, ended_at timestamptz, winner text, reason text, settings jsonb NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS players (game_id uuid NOT NULL REFERENCES games(id) ON DELETE CASCADE, player_id text NOT NULL, name text NOT NULL, color integer NOT NULL, uid text, role text, alive boolean NOT NULL DEFAULT true, PRIMARY KEY (game_id, player_id))`,
  `CREATE TABLE IF NOT EXISTS events (id bigserial PRIMARY KEY, boot_id text NOT NULL, seq integer NOT NULL, game_id uuid, type text NOT NULL, at timestamptz NOT NULL, text text NOT NULL, data jsonb NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS events_boot_seq ON events (boot_id, seq)`,
  `CREATE TABLE IF NOT EXISTS votes (id bigserial PRIMARY KEY, game_id uuid NOT NULL REFERENCES games(id) ON DELETE CASCADE, meeting_no integer NOT NULL, voter_id text NOT NULL, target text NOT NULL, at timestamptz NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS votes_unique ON votes (game_id, meeting_no, voter_id)`,
];

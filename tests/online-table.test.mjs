import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { startOnlineTable, onlineCommand, onlineTick } from '../tools/online-table.js';
import { hashState, legalMoves, replay } from '../js/rules.js';
import { unpackOnlineCommand } from '../js/match.js';

const day = 86_400_000;
const players = [{ id: 'a', name: 'North' }, { id: 'b', name: 'South' }];
const context = (extra = {}) => ({ now: 10_000, random: 0.81, players, ...extra });
const room = (metadata) => ({ metadata, roster: players.map((p) => ({ userId: p.id, name: p.name })) });
const send = (ctx, game, id, command, extra = {}) => onlineCommand({
  ...ctx, ...extra, sessionState: structuredClone(game.sessionState), message: { from: id, data: { version: game.sessionState.version, ...command } },
});
const view = (game) => game.broadcast[0].data;

test('an authenticated turn publishes no future dice and rejects stale or opposing actions', () => {
  const ctx = context({ matchmaking: true });
  const game = startOnlineTable(ctx);
  const state = view(game).state;
  assert.equal('rng' in state || 'seed' in state.cfg || 'scriptedDice' in state, false);
  assert.equal('replay' in view(game), false);
  const active = game.sessionState.players[state.active].id;
  const other = game.sessionState.players[1 - state.active].id;
  assert.equal(send(ctx, game, 'guest', { type: 'sync' }).error, 'not seated');
  assert.equal(send(ctx, game, other, { type: 'roll' }).error, 'out of turn');
  assert.equal(send(ctx, game, active, { type: 'roll', version: -1 }).error, 'position changed');
  const rolled = send(ctx, game, active, { type: 'roll', player: 1 - state.active });
  assert.equal(rolled.ok, true);
  assert.equal(view(rolled).state.active, state.active);
  assert.equal(view(rolled).state.dice.length, 2);
});

test('correspondence preserves the three-day deadline across roll and partial moves, then forfeits the match', () => {
  const ctx = context({ room: room({ days: 3, target: 5 }) });
  const game = startOnlineTable(ctx);
  const { active } = view(game).state;
  const actor = game.sessionState.players[active].id;
  const deadline = ctx.now + 3 * day;
  assert.equal(view(game).deadline, deadline);
  assert.equal(game.sessionState.summary.turnPlayerId, actor);
  assert.equal(game.sessionState.summary.deadline, deadline);
  const rolled = send(ctx, game, actor, { type: 'roll' }, { now: ctx.now + day });
  assert.equal(view(rolled).deadline, deadline);
  const play = legalMoves(rolled.sessionState.game)[0];
  const moved = send(ctx, rolled, actor, { type: 'move', ...play }, { now: ctx.now + 2 * day });
  assert.equal(view(moved).deadline, deadline);
  assert.equal(moved.sessionState.summary.moveCount, 1);
  const expired = onlineTick({ ...ctx, now: deadline, sessionState: structuredClone(moved.sessionState) });
  assert.equal(view(expired).status, 'complete');
  assert.equal(view(expired).series.winner, 1 - active);
  assert.equal(expired.eloUpdates, undefined);
  const saved = view(expired).replay;
  assert.equal(replay(saved.cfg, saved.commands.map(unpackOnlineCommand)).finalHash, hashState(expired.sessionState.game));
});

test('the classic platform script routes online play and existing solo scores separately', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bearing-platform-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'script.js');
  const builder = fileURLToPath(new URL('../tools/build-platform.mjs', import.meta.url));
  execFileSync(process.execPath, [builder, file]);
  const sandbox = {};
  runInNewContext(readFileSync(file, 'utf8'), sandbox);
  const { game } = sandbox;
  assert.equal(game.queues[0].key, 'duel');
  assert.equal(game.persistent, true);
  const solo = context({ players: [players[0], { id: 'bot', ai: true }] });
  const practice = game.createSession(solo);
  const scored = game.onPlayerMessage({
    ...solo, sessionState: practice.sessionState,
    message: { from: 'a', data: { type: 'result', scores: { 'high-score': 42 } } },
  });
  assert.equal(scored.scores['high-score'].a, 42);
  const ranked = context({ matchmaking: true });
  const table = game.createSession(ranked);
  const from = table.sessionState.summary.turnPlayerId;
  const synced = game.onPlayerMessage({ ...ranked, sessionState: table.sessionState, message: { from, data: { type: 'sync' } } });
  assert.equal(view(synced).status, 'active');
  assert.equal(synced.broadcast[0].to[0], from);
  assert.equal(view(synced).state.cfg.seed, undefined);
});

test('a scheduled event waits for time and seats, while sit-and-go starts when the second seat fills', () => {
  const ctx = context({ room: room({ event: 'scheduled', startAt: 20_000, target: 7 }) });
  const table = startOnlineTable(ctx);
  assert.equal(view(table).status, 'waiting');
  assert.equal(view(table).state, null);
  assert.equal(onlineTick({ ...ctx, now: 20_000, sessionState: structuredClone(table.sessionState) }).sessionState.status, 'active');
  const early = startOnlineTable({ ...ctx, players: players.slice(0, 1), room: room({ event: 'sit-and-go' }) });
  assert.equal(view(early).status, 'waiting');
  const filled = onlineTick({ ...ctx, sessionState: structuredClone(early.sessionState) });
  assert.equal(view(filled).players.length, 2);
  assert.equal(view(filled).status, 'active');
});

test('a parked scheduled event uses the announced start when computing time on return', () => {
  const startAt = 20_000;
  const ctx = context({ room: room({ event: 'scheduled', startAt, days: 2 }) });
  const waiting = startOnlineTable(ctx);
  const wake = onlineTick({ ...ctx, now: startAt + day, sessionState: structuredClone(waiting.sessionState) });
  assert.equal(view(wake).status, 'active');
  assert.equal(view(wake).deadline, startAt + 2 * day);
  const tooLate = onlineTick({ ...ctx, now: startAt + 3 * day, sessionState: structuredClone(waiting.sessionState) });
  assert.equal(view(tooLate).status, 'complete');
  assert.equal(tooLate.result.reason, 'flag');
});

test('rated completion reads host rankings, then awards both accounts once', () => {
  const ctx = context({ matchmaking: true, playerStates: {} });
  const game = startOnlineTable(ctx);
  const loser = view(game).state.active;
  assert.deepEqual(view(game).ratings, [1500, 1500]);
  assert.deepEqual(game.eloUpdates, { a: 1500, b: 1500 });
  const result = onlineTick({ ...ctx, now: ctx.now + 400_000, sessionState: structuredClone(game.sessionState) });
  assert.equal(result.result.reason, 'flag');
  assert.equal(result.eloUpdates[game.sessionState.players[loser].id], 1484);
  assert.equal(result.eloUpdates[game.sessionState.players[1 - loser].id], 1516);
  assert.equal(view(result).ratings[loser], 1484);
  assert.equal(result.playerStates[game.sessionState.players[loser].id].losses, 1);
  assert.equal(result.result.winnerUserId, game.sessionState.players[1 - loser].id);
  assert.equal(onlineTick({ ...ctx, now: ctx.now + 500_000, sessionState: result.sessionState }).eloUpdates, undefined);
});

test('both players ready for the next leg, preserving the cube and match score', () => {
  const ctx = context({ room: room({ target: 5 }) });
  const table = startOnlineTable(ctx);
  const p = view(table).state.active;
  const actor = players[p].id;
  const responder = players[1 - p].id;
  const offered = send(ctx, table, actor, { type: 'double' });
  const accepted = send(ctx, offered, responder, { type: 'accept' });
  const pending = send(ctx, accepted, actor, { type: 'roll' });
  const resigned = send(ctx, pending, responder, { type: 'concede' });
  assert.equal(view(resigned).status, 'complete');
  assert.equal(view(resigned).series.winner, p);
  let played = pending;
  while (view(played).state.active === p) {
    const move = legalMoves(played.sessionState.game)[0];
    played = send(ctx, played, actor, move ? { type: 'move', ...move } : { type: 'pass' });
  }
  const redoubled = send(ctx, played, responder, { type: 'double' });
  const declined = send(ctx, redoubled, actor, { type: 'decline' });
  assert.equal(view(declined).status, 'between');
  const first = send(ctx, declined, actor, { type: 'ready' });
  assert.equal(view(first).status, 'between');
  const second = send(ctx, first, responder, { type: 'ready' });
  assert.equal(view(second).status, 'active');
  assert.equal(view(second).series.game, 2);
  assert.equal(view(second).series.scores[1 - p], 2);
  assert.equal(view(second).state.cube.value, 2);
  assert.equal(view(second).state.cube.owner, 1 - p);
  assert.equal(view(second).state.active, 1 - p);
});

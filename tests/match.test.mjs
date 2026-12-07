import test from 'node:test';
import assert from 'node:assert/strict';
import * as Rules from '../js/rules.js';
import { practiceDef } from '../js/content.js';
import * as Match from '../js/match.js';

const start = (variant, seed = 4242) => practiceDef('casual', Rules.VARIANTS[variant].ruleset, seed, 2, variant);

test('the named duel openings use their own marker totals and keep deterministic replays', () => {
  const nack = Rules.createGame(start('nackgammon'));
  assert.deepEqual(nack.points.slice(21).map((p) => p.count), [0, 2, 2]);
  assert.equal(Rules.pipCount(nack, 0), 194);
  const cfg = start('hypergammon');
  cfg.layout = { points: [{ point: 0, owner: 0, count: 1 }, { point: 1, owner: 1, count: 3 }], off: [2, 0] };
  cfg.scriptedDice = [[1, 1]];
  const commands = [{ type: 'roll', player: 0 }, { type: 'move', player: 0, from: 0, to: 'off', die: 1 }];
  const game = Rules.replay(cfg, commands);
  assert.equal(game.state.winner, 0);
  assert.equal(game.state.off[0], 3);
  assert.equal(game.state.result.points, 1);
  assert.equal(game.finalHash, Rules.replay(cfg, commands).finalHash);
});

test('Narde and Nardi have a cubeless head rather than opening contact', () => {
  for (const variant of ['narde', 'nardi']) {
    const cfg = start(variant);
    cfg.options.openingSeat = 0;
    cfg.scriptedDice = [[3, 3]];
    let state = Rules.createGame(cfg);
    assert.equal(state.points[0].count, 15);
    assert.equal(state.points[12].count, 15);
    assert.equal(Rules.canDouble(state), false);
    state = Rules.applyCommand(state, { type: 'roll', player: 0 }).state;
    for (let i = 0; i < 2; i++) {
      const move = Rules.legalMoves(state).find((m) => m.from === 0);
      assert.ok(move);
      state = Rules.applyCommand(state, { type: 'move', player: 0, ...move }).state;
    }
    assert.equal(state.turnRules.head, 2);
    assert.ok(Rules.legalMoves(state).every((m) => m.from !== 0 && !m.hit));
  }
});

test('Tavla and Takhte bar a home-board hit-and-run and have no cube', () => {
  for (const variant of ['tavla', 'takhte']) {
    const cfg = start(variant);
    cfg.options.openingSeat = 0;
    cfg.scriptedDice = [[2, 1]];
    cfg.layout = { points: [
      { point: 4, owner: 0, count: 1 }, { point: 5, owner: 0, count: 1 },
      { point: 2, owner: 1, count: 1 }, { point: 23, owner: 1, count: 14 },
    ], off: [13, 0] };
    let state = Rules.createGame(cfg);
    assert.equal(Rules.canDouble(state), false);
    state = Rules.applyCommand(state, { type: 'roll', player: 0 }).state;
    const hit = Rules.applyCommand(state, { type: 'move', player: 0, from: 4, to: 2, die: 2 });
    assert.equal(hit.ok, true);
    assert.equal(hit.state.rail[1], 1);
    assert.ok(Rules.legalMoves(hit.state).every((m) => m.from !== 2));
  }
});

test('the series carries the standing cube and scores each game once', () => {
  const start = Match.createMatch(3);
  const game1 = Match.scoreGame(start, 1, { winner: 0, points: 2 }, { value: 2, owner: 1 });
  assert.deepEqual(game1.scores, [2, 0]);
  assert.equal(Match.scoreGame(game1, 1, { winner: 0, points: 2 }, { value: 2, owner: 1 }), game1);
  const next = Match.nextGame(game1);
  const cfg = practiceDef('steady', 'duel', 42);
  cfg.options.startingCube = next.cube;
  cfg.options.openingSeat = 1;
  const game = Rules.createGame(cfg);
  assert.deepEqual(game.cube, { value: 2, owner: 1, pending: null });
  assert.equal(game.active, 1);
  assert.equal(Rules.canDouble(game), true);
  const end = Match.scoreGame(next, 2, { winner: 0, points: 2 }, game.cube);
  assert.equal(end.winner, 0);
  assert.equal(Match.nextGame(end), null);
});

test('changing decision seat refreshes its delay and only that player spends reserve', () => {
  let clock = Match.handClock(Match.createClock('quick'), 0);
  clock = Match.chargeClock(clock, 1400);
  assert.equal(clock.delay, 2600);
  clock = Match.chargeClock(Match.handClock(clock, 0), 4000);
  assert.deepEqual(clock.remaining, [118600, 120000]);
  clock = Match.chargeClock(Match.handClock(clock, 1), 124500);
  assert.deepEqual(clock.remaining, [118600, 0]);
  const cfg = practiceDef('steady', 'duel', 42);
  cfg.options.clock = true;
  const state = Rules.createGame(cfg);
  assert.equal(Rules.applyCommand(state, { type: 'flag', player: 1 }).ok, false);
  assert.equal(Rules.applyCommand(state, { type: 'flag', player: 0 }).state.result.reason, 'flag');
});

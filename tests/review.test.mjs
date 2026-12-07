import test from 'node:test';
import assert from 'node:assert/strict';
import * as Rules from '../js/rules.js';
import { duelLayout, practiceDef } from '../js/content.js';
import { reviewGame } from '../js/review.js';
import { QUIZZES, quizPosition } from '../js/tactics.js';
import { normalizeProgress, mergeProgress } from '../js/progress.js';

test('the study timeline replays positions, compares cube answers, and tallies both dice', () => {
  const cfg = practiceDef('casual', 'duel', 4242);
  cfg.layout = duelLayout([[17, 15]], [[23, 1]], { off1: 14 });
  cfg.options.openingSeat = 1;
  cfg.scriptedDice = [[2, 2]];
  const commands = [
    { type: 'double', player: 1 },
    { type: 'accept', player: 0 },
    { type: 'roll', player: 1 },
    { type: 'move', player: 1, from: 23, to: 'off', die: 2 },
  ];
  const cursor = reviewGame(cfg, commands);
  const rows = [];
  let step = cursor.next();
  while (!step.done) { if (step.value) rows.push(step.value); step = cursor.next(); }
  const response = rows.find((row) => row.chosen.type === 'accept');
  assert.equal(response.better.type, 'decline');
  assert.equal(response.blunder, true);
  assert.equal(response.before.cube.pending.value, 2);
  assert.equal(response.after.cube.value, 2);
  assert.equal(step.value[1].doubles, 1);
  assert.equal(step.value[1].diceLuck, -0.2);
  assert.ok(step.value[0].performance < 100);
});

test('authored quiz solutions are legal commands and the positions are freshly replayable', () => {
  for (const quiz of QUIZZES) {
    const state = quizPosition(quiz);
    for (const index of quiz.answers) {
      const command = quiz.choices[index];
      assert.equal(Rules.applyCommand(state, { ...command, player: 0 }).ok, true, quiz.id);
    }
    assert.equal(Rules.hashState(state), Rules.hashState(quizPosition(quiz)), quiz.id);
  }
});

test('disjoint analysis summaries and solved puzzles merge without duplicate entries', () => {
  const a = normalizeProgress({ reviews: { first: { at: 100 } }, quizzes: { 'two-off': true } });
  const b = normalizeProgress({ reviews: { second: { at: 200 } }, quizzes: { 'save-a-point': true } });
  const merged = mergeProgress(a, b);
  assert.deepEqual(Object.keys(merged.reviews), ['second', 'first']);
  assert.deepEqual(merged.quizzes, { 'two-off': true, 'save-a-point': true });
});

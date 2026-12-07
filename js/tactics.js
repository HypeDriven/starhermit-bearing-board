import { applyCommand, createGame } from './rules.js';
import { duelLayout } from './content.js';

const move = (from, to, die) => ({ type: 'move', from, to, die });

export const QUIZZES = [
  {
    id: 'two-off', layout: duelLayout([[2, 1], [0, 1]], [[20, 15]], { off0: 13 }),
    roll: [3, 1], action: { type: 'roll', player: 0 },
    choices: [move(2, 'off', 3), move(2, 1, 1), move(0, 'off', 1)],
    answers: [0, 2],
  },
  {
    id: 'rail-entry', layout: duelLayout([[13, 1]], [[23, 1], [22, 2], [0, 12]], { rail0: 1, off0: 13 }),
    roll: [1, 2], action: { type: 'roll', player: 0 },
    choices: [move('rail', 22, 2), move(13, 11, 2), move('rail', 23, 1)],
    answers: [2],
  },
  {
    id: 'save-a-point', layout: duelLayout([[17, 15]], [[23, 1]], { off1: 14 }),
    action: { type: 'double', player: 1 },
    choices: [{ type: 'accept' }, { type: 'decline' }],
    answers: [1],
  },
];

export function quizPosition(quiz) {
  const cfg = {
    id: quiz.id, version: 1, ruleset: 'duel', players: 2, seed: 1701,
    options: { cube: true, openingSeat: quiz.action.player }, layout: quiz.layout,
    scriptedDice: quiz.roll ? [quiz.roll] : [],
  };
  const opening = applyCommand(createGame(cfg), quiz.action);
  if (!opening.ok) throw new Error('bad puzzle opening');
  return opening.state;
}

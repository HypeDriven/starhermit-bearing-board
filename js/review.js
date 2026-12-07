import * as AI from './ai.js';
import * as Rules from './rules.js';

export const BLUNDER = 0.08;
const EXPECTED_ROLL_PIPS = 49 / 6;
const result = (chosen, better, loss) => ({ chosen, better: loss > 0.001 ? better : chosen, loss });

function cubeDecision(state, seat, command) {
  const edge = AI.analysisValue(state, seat);
  if (state.phase === 'cube') {
    const points = state.cube.value;
    const take = Math.max(-2, Math.min(2, 2 * edge));
    const drop = -1;
    const better = take > drop ? 'accept' : 'decline';
    return result(command, { type: better }, Math.max(0, (better === command.type ? 0 : Math.abs(take - drop)) * points));
  }
  if (!Rules.canDouble(state)) return null;
  // A take hands the other seat control of the cube, so reserve part of the
  // offer value for the opponent's option to redouble.
  const keep = edge;
  const offer = Math.min(1, 2 * edge - 0.14);
  const better = offer > keep ? 'double' : 'roll';
  return result(command, { type: better }, Math.max(0, (better === command.type ? 0 : Math.abs(offer - keep)) * state.cube.value));
}

function checkerDecision(state, seat, command) {
  const legal = Rules.legalMoves(state);
  const chosen = legal.find((move) => move.from === command.from && move.to === command.to && move.die === command.die);
  if (legal.length < 2 || !chosen) return null;
  const candidate = AI.planTurn(state, seat, 'sharp', 1200).moves[0];
  if (!candidate || (candidate.from === chosen.from && candidate.to === chosen.to && candidate.die === chosen.die))
    return result(command, command, 0);
  const better = AI.moveValue(state, seat, candidate);
  const actual = AI.moveValue(state, seat, chosen);
  return result(command, { type: 'move', ...candidate }, Math.max(0, (better - actual) * state.cube.value));
}

/** Replay read-only snapshots and let the caller process one command at a time. */
export function* reviewGame(cfg, commands) {
  let state = Rules.createGame(cfg);
  const stats = Array.from({ length: state.cfg.players }, () => ({ decisions: 0, loss: 0, blunders: 0, rolls: 0, doubles: 0, diceDelta: 0 }));
  for (const [index, command] of commands.entries()) {
    if (state.winner >= 0) break;
    const before = state;
    const step = Rules.applyCommand(before, command);
    state = step.state;
    if (!step.ok) { yield null; continue; }
    const seat = before.phase === 'cube' ? (before.cube.pending.by + 1) % before.cfg.players : before.active;
    const totals = stats[seat];
    if (command.type === 'roll') {
      const roll = step.events.find((event) => event.type === 'roll').dice;
      const doubles = roll[0] === roll[1];
      totals.rolls++;
      if (doubles) totals.doubles++;
      totals.diceDelta += roll[0] + roll[1] + (doubles ? roll[0] * 2 : 0) - EXPECTED_ROLL_PIPS;
    }
    const decision = command.type === 'move'
      ? checkerDecision(before, seat, command)
      : ['roll', 'double', 'accept', 'decline'].includes(command.type) ? cubeDecision(before, seat, command) : null;
    if (!decision) { yield null; continue; }
    const normalized = decision.loss / before.cube.value;
    const blunder = normalized >= BLUNDER;
    totals.decisions++;
    totals.loss += normalized;
    if (blunder) totals.blunders++;
    yield { index, turn: before.turnNum, seat, before, after: state, blunder, ...decision };
  }
  return stats.map((s) => ({
    decisions: s.decisions, blunders: s.blunders, rolls: s.rolls, doubles: s.doubles,
    diceLuck: Math.round(s.diceDelta * 10) / 10,
    performance: s.decisions ? Math.round(100 * Math.exp(-3 * s.loss / s.decisions)) : null,
  }));
}

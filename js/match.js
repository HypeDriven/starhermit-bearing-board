export const MATCH_TARGETS = [0, 1, 3, 5, 7, 9, 11];
export const CLOCKS = {
  open: { label: 'Untimed', reserve: 0, delay: 0 },
  quick: { label: 'Quick', reserve: 120000, delay: 4000 },
  steady: { label: 'Steady', reserve: 300000, delay: 8000 },
  thoughtful: { label: 'Thoughtful', reserve: 720000, delay: 12000 },
};

/** @returns {{target:number,scores:number[],game:number,winner:number|null,cube:{value:number,owner:number}|null,lastWinner:number|null}} */
export function createMatch(target) {
  if (!Number.isInteger(target) || target < 1) throw new RangeError('invalid match target');
  return { target, scores: [0, 0], game: 1, winner: null, cube: null, lastWinner: null };
}

/** Materialize one game's award. A finished game is never scored twice. */
/** @param {NonNullable<ReturnType<typeof createMatch>>} match @returns {ReturnType<typeof createMatch>} */
export function scoreGame(match, game, result, cube) {
  if (match.winner !== null || match.lastWinner !== null || game !== match.game) return match;
  const scores = match.scores.slice();
  scores[result.winner] += result.points;
  return {
    ...match, scores, lastWinner: result.winner,
    winner: scores[result.winner] >= match.target ? result.winner : null,
    cube: cube.value === 1 ? null : { value: cube.value, owner: cube.owner },
  };
}

export function nextGame(match) {
  return match.winner !== null || match.lastWinner === null ? null : {
    ...match, game: match.game + 1, lastWinner: null,
  };
}

export function createClock(preset) {
  const rule = CLOCKS[preset];
  return rule?.reserve ? { preset, remaining: [rule.reserve, rule.reserve], delay: rule.delay, seat: -1 } : null;
}

export function chargeClock(clock, nowElapsed) {
  if (!clock || clock.seat < 0 || nowElapsed <= 0) return clock;
  const buffered = Math.min(clock.delay, nowElapsed);
  const remaining = clock.remaining.slice();
  remaining[clock.seat] = Math.max(0, remaining[clock.seat] - (nowElapsed - buffered));
  return { ...clock, delay: clock.delay - buffered, remaining };
}

export function handClock(clock, seat) {
  if (!clock || clock.seat === seat) return clock;
  return { ...clock, seat, delay: CLOCKS[clock.preset].delay };
}

export function packOnlineCommand({ type, player, from, to, die }) {
  return type === 'move' ? [type, player, from === 'rail' ? -1 : from, to === 'off' ? -1 : to, die] : [type, player];
}

export function unpackOnlineCommand([type, player, from, to, die]) {
  return type === 'move'
    ? { type, player, from: from === -1 ? 'rail' : from, to: to === -1 ? 'off' : to, die }
    : { type, player };
}

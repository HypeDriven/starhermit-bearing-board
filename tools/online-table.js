// Bundled with the deterministic board rules for StarHermit's authoritative
// game script. The only clock and randomness here come from the host.
import * as Rules from '../js/rules.js';
import * as Match from '../js/match.js';

const DAY = 86_400_000;
const INITIAL_RATING = 1500;
// The session state and final broadcast share a 64 KB response budget.
const MAX_REPLAY_ACTIONS = 1200;
const PUBLIC_COMMANDS = new Set(['roll', 'move', 'pass', 'double', 'accept', 'decline', 'concede']);
const reject = (error) => ({ ok: false, error });
const randomSeed = (ctx) => Math.floor(ctx.random * 0x100000000) >>> 0;
const readRating = (record) => Number.isFinite(record?.elo) ? record.elo : INITIAL_RATING;

function tableOptions(ctx) {
  const metadata = ctx.room?.metadata ?? {};
  const rated = !!ctx.matchmaking && !metadata.event && !metadata.days;
  const variant = Object.hasOwn(Rules.VARIANTS, metadata.variant) ? metadata.variant : undefined;
  const target = Match.MATCH_TARGETS.includes(metadata.target) && metadata.target > 0 ? metadata.target : 3;
  const days = [1, 2, 3].includes(metadata.days) ? metadata.days : !ctx.room && !rated ? 1 : 0;
  const speed = !days && Object.hasOwn(Match.CLOCKS, metadata.speed) ? metadata.speed : rated ? 'steady' : 'open';
  const event = metadata.event === 'scheduled' || metadata.event === 'sit-and-go' ? metadata.event : null;
  const startAt = event === 'scheduled' && Number.isSafeInteger(metadata.startAt)
    ? Math.min(Math.max(metadata.startAt, ctx.now), ctx.now + 30 * DAY) : ctx.now;
  return { rated, variant, target, days, speed, event, startAt };
}

function guests(ctx) {
  const seats = [];
  const roster = ctx.room?.roster ?? ctx.players.map((p) => ({ userId: p.id, name: p.displayName || p.name, ai: p.ai }));
  for (const person of roster) {
    if (person.ai || !person.userId || seats.some((seat) => seat.id === person.userId)) continue;
    if (!ctx.players.some((p) => p.id === person.userId && !p.ai)) continue;
    seats.push({ id: person.userId, name: String(person.displayName || person.name || '').slice(0, 48) });
    if (seats.length === 2) break;
  }
  return seats;
}

function decidingSeat(game) {
  return game.phase === 'cube' ? 1 - game.cube.pending.by : game.active;
}

function newLeg(table, ctx, previousWinner = null, startsAt = ctx.now) {
  const variant = Rules.VARIANTS[table.options.variant];
  const cube = variant?.cube ?? true;
  const seed = randomSeed(ctx);
  table.config = {
    id: 'online-' + table.series.game, version: 1, kind: 'online', variant: table.options.variant,
    players: 2, ruleset: variant?.ruleset ?? 'duel', seed,
    options: {
      cube, clock: !!(table.options.days || Match.CLOCKS[table.options.speed].reserve),
      openingSeat: previousWinner ?? (seed % 2),
      ...(cube && table.series.cube ? { startingCube: table.series.cube } : {}),
    },
  };
  table.game = Rules.createGame(table.config);
  table.clock = Match.handClock(Match.createClock(table.options.speed), decidingSeat(table.game));
  table.turnAt = startsAt;
  table.clockAt = startsAt;
  table.status = 'active';
  table.ready = [false, false];
  table.log = [];
}

/** A broadcast never contains the unpublished seed, RNG state or queued dice. */
function turnView(table, now, events = []) {
  let state = null;
  if (table.game) {
    const { rng, scriptedDice, cfg, ...publicState } = table.game;
    const { seed, ...publicConfig } = cfg;
    state = { ...publicState, cfg: publicConfig };
  }
  return {
    type: 'bearing-table', version: table.version, status: table.status, options: table.options,
    players: table.players, series: table.series, state, ready: table.ready, events,
    ratings: table.ratings,
    clock: table.clock && { ...table.clock, at: table.clockAt },
    deadline: table.status === 'active' && table.options.days ? table.turnAt + table.options.days * DAY : null,
    now, ...(table.log && (table.status === 'between' || table.status === 'complete')
      ? { replay: { cfg: table.config, commands: table.log } } : {}),
  };
}

function publish(table, ctx, events = [], to = 'all') {
  const view = turnView(table, ctx.now, events);
  const active = table.status === 'active';
  table.summary = {
    status: table.status === 'complete' ? 'finished' : 'active',
    turnPlayerId: active ? table.players[decidingSeat(table.game)].id : null,
    moveCount: table.moves,
    deadline: view.deadline ?? (active && table.clock
      ? table.clockAt + table.clock.delay + table.clock.remaining[table.clock.seat] : null),
  };
  return { ok: true, sessionState: table, broadcast: [{ to, data: view }] };
}

function complete(table, ctx, events) {
  const result = { kind: 'finished', winner: table.series.winner,
    winnerUserId: table.players[table.series.winner].id, reason: table.game.result.reason };
  if (!table.options.rated) return { ...publish(table, ctx, events), result };
  const records = table.players.map(({ id }) => ctx.playerStates?.[id] ?? {});
  const [a, b] = records.map(readRating);
  const expected = 1 / (1 + 10 ** ((b - a) / 400));
  const delta = Math.round(32 * ((table.series.winner === 0 ? 1 : 0) - expected));
  table.ratings = [Math.max(100, a + delta), Math.max(100, b - delta)];
  const eloUpdates = {};
  const playerStates = {};
  table.players.forEach(({ id }, seat) => {
    const won = table.series.winner === seat;
    const record = records[seat];
    const elo = table.ratings[seat];
    eloUpdates[id] = elo;
    playerStates[id] = { ...record, elo, matches: (record.matches || 0) + 1,
      wins: (record.wins || 0) + Number(won), losses: (record.losses || 0) + Number(!won) };
  });
  return { ...publish(table, ctx, events), result, eloUpdates, playerStates };
}

function apply(table, ctx, command) {
  const seat = decidingSeat(table.game);
  const clock = Match.chargeClock(table.clock, Math.max(0, ctx.now - table.clockAt));
  const step = Rules.applyCommand(table.game, command);
  if (!step.ok) return reject(step.events[0]?.reason ?? 'illegal move');
  table.game = step.state;
  if (table.log) {
    if (table.log.length < MAX_REPLAY_ACTIONS) table.log.push(Match.packOnlineCommand(command));
    else table.log = null;
  }
  if (command.type === 'move') table.moves++;
  table.version++;
  if (table.game.result) {
    table.series = Match.scoreGame(table.series, table.series.game, table.game.result, table.game.cube);
    if ((command.type === 'flag' || command.type === 'concede') && table.series.winner === null) {
      const winner = table.game.result.winner;
      table.series.scores[winner] = table.series.target;
      table.series.winner = winner;
    }
    table.status = table.series.winner === null ? 'between' : 'complete';
    table.clock = null;
    if (table.status === 'complete') return complete(table, ctx, step.events);
  } else {
    const nextSeat = decidingSeat(table.game);
    table.clock = Match.handClock(clock, nextSeat);
    table.clockAt = ctx.now;
    // A correspondence turn starts with its roll, includes all checker moves
    // and the pass, and only resets on a decision hand-off.
    if (seat !== nextSeat) table.turnAt = ctx.now;
  }
  return publish(table, ctx, step.events);
}

function advance(table, ctx) {
  let changed = false;
  let firstRatings = null;
  if (table.status === 'waiting') {
    const seats = guests(ctx);
    if (seats.length !== table.players.length || seats.some((seat, index) => seat.id !== table.players[index].id)) {
      table.players = seats;
      table.seatedAt = seats.length === 2 ? ctx.now : null;
      changed = true;
    }
    if (table.players.length === 2 && ctx.now >= table.options.startAt) {
      // Persistent tables can be parked while empty. On resume, compute the
      // first deadline from the scheduled instant if the seats were full.
      newLeg(table, ctx, null, Math.max(table.options.startAt, table.seatedAt ?? ctx.now));
      if (table.options.rated) {
        table.ratings = table.players.map(({ id }) => readRating(ctx.playerStates?.[id]));
        firstRatings = table.players.filter(({ id }) => !Number.isFinite(ctx.playerStates?.[id]?.elo));
      }
      changed = true;
    }
  }
  if (changed) table.version++;
  if (table.status === 'active') {
    const seat = decidingSeat(table.game);
    const clock = Match.chargeClock(table.clock, Math.max(0, ctx.now - table.clockAt));
    const expired = table.options.days && ctx.now >= table.turnAt + table.options.days * DAY;
    if (expired || (clock && !clock.remaining[seat])) return apply(table, ctx, { type: 'flag', player: seat });
  }
  if (!changed) return null;
  const out = publish(table, ctx);
  if (firstRatings?.length) {
    out.eloUpdates = {};
    out.playerStates = {};
    for (const { id } of firstRatings) {
      out.eloUpdates[id] = INITIAL_RATING;
      out.playerStates[id] = { ...ctx.playerStates?.[id], elo: INITIAL_RATING };
    }
  }
  return out;
}

export function startOnlineTable(ctx) {
  const options = tableOptions(ctx);
  const players = guests(ctx);
  const table = {
    mode: 'bearing', options, players, seatedAt: players.length === 2 ? ctx.now : null, status: 'waiting', version: 0,
    series: Match.createMatch(options.target), game: null, clock: null, ready: [false, false], moves: 0, ratings: null,
  };
  return advance(table, ctx) ?? publish(table, ctx);
}

export function onlineTick(ctx) {
  return advance(ctx.sessionState, ctx) ?? { ok: true };
}

export function onlineCommand(ctx) {
  const table = ctx.sessionState;
  const actor = ctx.message?.from;
  if (!guests(ctx).some((seat) => seat.id === actor)) return reject('not seated');
  const changed = advance(table, ctx);
  if (changed) return changed;
  const command = ctx.message.data ?? {};
  if (command.type === 'sync') return publish(table, ctx, [], [actor]);
  if (command.version !== table.version) return reject('position changed');
  const seat = table.players.findIndex((p) => p.id === actor);
  if (seat < 0) return reject('not seated');
  if (command.type === 'ready' && table.status === 'between') {
    if (table.ready[seat]) return publish(table, ctx, [], [actor]);
    table.ready[seat] = true;
    table.version++;
    if (table.ready.every(Boolean)) {
      const winner = table.series.lastWinner;
      table.series = Match.nextGame(table.series);
      newLeg(table, ctx, winner);
    }
    return publish(table, ctx);
  }
  if (table.status !== 'active' || !PUBLIC_COMMANDS.has(command.type)) return reject('action unavailable');
  if (command.type !== 'concede' && seat !== decidingSeat(table.game)) return reject('out of turn');
  if (command.type === 'move') {
    const { from, to, die } = command;
    if (!(from === 'rail' || Number.isInteger(from) && from >= 0 && from < 24) ||
        !(to === 'off' || Number.isInteger(to) && to >= 0 && to < 24) ||
        !Number.isInteger(die) || die < 1 || die > 6) return reject('invalid checker move');
    return apply(table, ctx, { type: 'move', player: seat, from, to, die });
  }
  return apply(table, ctx, { type: command.type, player: seat });
}

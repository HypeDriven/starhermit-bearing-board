// The runner installs this entry point in a disposable package. The same
// game script and SDK used by the published client handle every action.
import { text } from "starhermit:draw";
import { onRender, onStart, type JsonValue } from "starhermit:engine";
import { connectGame, matchmaking, player, rooms, serverTime, sessions } from "starhermit:platform";
import { legalMoves } from "../js/rules.js";

const DAY = 86_400_000;
type Seat = { id: string };
type View = {
  type: string;
  version: number;
  status: "active" | "between" | "complete" | "waiting";
  options: { rated: boolean; days: number; event: string | null; startAt: number };
  series: { game: number; winner: number | null; scores: number[]; target: number };
  players: Seat[];
  ready: boolean[];
  ratings?: [number, number] | null;
  state: { active: number; dice: number[]; cfg: Record<string, unknown>; phase: string } & Record<string, unknown>;
  deadline: number | null;
  now: number;
  replay?: unknown;
};

const notices = ["Starting two-player fixture"];
function note(message: string): void {
  notices.push(message);
  console.log(message);
}
function need(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const pause = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });
async function waitFor<T>(label: string, read: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const until = Date.now() + 18_000;
  do {
    const value = await read();
    if (value !== undefined) return value;
    await pause(120);
  } while (Date.now() < until);
  throw new Error(`Timed out waiting for ${label}`);
}

function openTable(sessionId: string) {
  const socket = connectGame(sessionId);
  let latest: View | undefined;
  let problem = "";
  socket.on("open", () => { socket.sendCommand({ type: "sync" }); });
  socket.on("error", (message) => { problem = message; });
  socket.on("game", (data) => {
    const view = data as unknown as View;
    // The SDK freezes game messages. The shared move search uses a mutable
    // position while it tries and restores each candidate move.
    if (view?.type === "bearing-table") latest = JSON.parse(JSON.stringify(view)) as View;
  });
  return {
    close: () => socket.close(),
    wait: (label: string, condition: (view: View) => boolean) => waitFor(label, () => {
      need(!problem, `Game socket: ${problem}`);
      return latest && condition(latest) ? latest : undefined;
    }),
    send: async (view: View, command: Record<string, JsonValue>) => {
      await waitFor(`accepted send of ${command.type}`, () =>
        socket.sendCommand({ ...command, version: view.version }) ? true : undefined);
    },
  };
}

async function takeTurn(table: ReturnType<typeof openTable>, opening: View): Promise<void> {
  await table.send(opening, { type: "roll" });
  let turn = await table.wait("rolled dice", (view) => view.version > opening.version);
  for (let used = 0; used < 4 && turn.state.active === opening.state.active; used++) {
    const move = legalMoves(turn.state)[0];
    if (!move) break;
    await table.send(turn, { type: "move", from: move.from, to: move.to, die: move.die });
    const before = turn.version;
    turn = await table.wait("accepted ranked move", (view) => view.version > before);
  }
  if (turn.state.active === opening.state.active) await table.send(turn, { type: "pass" });
}

async function playRanked(me: string, host: boolean): Promise<string> {
  const offered = await matchmaking.queues();
  need(offered.some((queue) => queue.key === "duel" && queue.players === 2), "Duel queue is missing");
  await matchmaking.enqueue(["duel"]);
  const sessionId = await waitFor("a matched ranked ticket", async () => {
    const ticket = await matchmaking.ticket();
    return ticket?.status === "matched" ? ticket.sessionId ?? undefined : undefined;
  });
  const table = openTable(sessionId);
  const opening = await table.wait("ranked opening", (view) => view.status === "active");
  need(opening.options.rated && opening.options.days === 0, "Ranked queue opened the wrong kind of game");
  need(!("rng" in opening.state || "seed" in opening.state.cfg || "scriptedDice" in opening.state || opening.replay), "Opening exposes future dice");
  const seat = opening.players.findIndex((entry) => entry.id === me);
  need(seat >= 0 && opening.players.length === 2, "Local player was not seated against one rival");
  const opponent = opening.players[1 - seat]!.id;
  const expected = host ? 1516 : 1484;
  note("Ranked queue seated both players");

  for (let game = 1; game <= opening.series.target; game++) {
    const active = await table.wait(`ranked game ${game}`, (view) => view.series.game === game && view.status === "active");
    if (host) {
      const alphaRoll = await table.wait("host can offer stakes", (view) => view.series.game === game && view.state.active === seat && view.state.phase === "roll");
      await table.send(alphaRoll, { type: "double" });
    } else {
      if (active.state.active === seat) await takeTurn(table, active);
      const offer = await table.wait("live opponent stake offer", (view) => view.series.game === game && view.state.phase === "cube");
      await table.send(offer, { type: "decline" });
    }
    const outcome = await table.wait(`ranked result ${game}`, (view) => view.series.game === game && view.status !== "active");
    need(outcome.series.scores[host ? seat : 1 - seat] === game && outcome.replay, "Missing game award or terminal replay");
    if (outcome.status === "complete") {
      need(outcome.series.winner === (host ? seat : 1 - seat), "Ranked winner was reversed");
      // This runtime's loopback script adapter does not persist eloUpdates.
      // Check the actual authority's final frame, before both sockets close.
      need(outcome.ratings?.[seat] === expected, "Final rating was missing or incorrect");
      break;
    }
    const ready = host ? outcome : await table.wait("host ready", (view) => view.status === "between" && view.ready[1 - seat] === true);
    await table.send(ready, { type: "ready" });
  }
  table.close();
  note(`Ranked match completed with Elo ${expected}`);
  return opponent;
}

async function privateSession(host: boolean, opponent: string, settings: Record<string, JsonValue>): Promise<{ room: string; session: string }> {
  if (host) {
    const metadata = settings.event === "scheduled" ? { ...settings, startAt: (await serverTime()) + 7_000 } : settings;
    const room = await rooms.create({ teamCount: 2, seatsPerTeam: 1, isVisible: false, backfillAiPlayers: false, metadata });
    need(room.participants.length === 1 && !room.gameSessionId, "A private room should wait for its second seat");
    await rooms.invite(room.id, opponent);
    await waitFor("invited opponent to join", async () => {
      const state = await rooms.get(room.id);
      return state?.participants.some((seat) => seat.userId === opponent) ? true : undefined;
    });
    const started = await rooms.start(room.id);
    need(started.gameSessionId, "Private room did not start a gameplay session");
    return { room: room.id, session: started.gameSessionId };
  }
  const invite = await waitFor("private room invitation", async () => (await rooms.invites()).find((entry) => entry.fromUserId === opponent));
  const room = await rooms.acceptInvite(invite.id);
  const session = await waitFor("private room to start", async () => (await rooms.get(room.id))?.gameSessionId ?? undefined);
  return { room: room.id, session };
}

// This synchronizes the fixture observers before either makes the first move.
// The game's gameplay socket still handles all rules and state.
async function startTogether(roomId: string, host: boolean): Promise<void> {
  const room = rooms.connect(roomId);
  let heard = false;
  room.on("control", (_from, kind) => { if (kind === (host ? "ready" : "event")) heard = true; });
  try {
    if (host) {
      await waitFor("private guest ready", () => heard && room.sendEvent("fixture-proceed") ? true : undefined);
      await pause(200);
    } else {
      let last = 0;
      await waitFor("private host ready", () => {
        if (heard) return true;
        if (Date.now() - last > 1800 && room.sendReady()) last = Date.now();
        return undefined;
      });
    }
  } finally { room.close(); }
}

async function playCorrespondence(me: string, id: string, roomId: string, host: boolean): Promise<void> {
  let table = openTable(id);
  const initial = await table.wait("private room opening", (view) => view.status === "active");
  need(initial.deadline && initial.options.days === 3 && initial.series.target === 5 && !initial.options.rated, "Private room did not preserve its chosen settings");
  need(initial.deadline - initial.now <= 3 * DAY && initial.deadline - initial.now >= 3 * DAY - 5_000, "Opening did not have a three-day deadline");
  const seat = initial.players.findIndex((entry) => entry.id === me);
  need(seat >= 0, "Local player absent from the private table");
  const first = initial.state.active;
  const listed = await sessions.get(id);
  need(listed?.status === "active" && listed.players.length === 2, "Both players must see the active private session");
  note("Private invite opened a five-point table with a three-day turn");
  await startTogether(roomId, host);
  if (first === seat) await table.send(initial, { type: "roll" });
  let turn = await table.wait("private roll", (view) => view.version > initial.version && view.state.dice.length >= 2);
  need(turn.deadline === initial.deadline, "Rolling restarted the correspondence deadline");
  if (first === seat) {
    table.close();
    table = openTable(id);
    const rejoined = await table.wait("reconnected private table", (view) => view.version >= turn.version);
    need(rejoined.version === turn.version && rejoined.deadline === initial.deadline, "Reconnect lost the current roll or deadline");
    turn = rejoined;
    for (let used = 0; used < 4 && turn.state.active === first; used++) {
      const move = legalMoves(turn.state)[0];
      if (!move) break;
      await table.send(turn, { type: "move", from: move.from, to: move.to, die: move.die });
      const before = turn.version;
      turn = await table.wait("accepted checker move", (view) => view.version > before);
      if (turn.state.active === first) need(turn.deadline === initial.deadline, "Checker move restarted the deadline");
    }
    if (turn.state.active === first) await table.send(turn, { type: "pass" });
  }
  const handed = await table.wait("private turn handed to the rival", (view) => view.state.active === 1 - first);
  need(handed.deadline && handed.deadline > initial.deadline && handed.deadline - handed.now === 3 * DAY, "Opponent did not receive a fresh three-day turn");
  table.close();
  note("Correspondence survived reconnect and handed off the deadline");
}

async function playEvent(host: boolean, opponent: string, event: "sit-and-go" | "scheduled"): Promise<void> {
  const match = await privateSession(host, opponent, { event, target: 7 });
  const table = openTable(match.session);
  if (event === "scheduled") {
    const waiting = await table.wait("scheduled waiting view", (view) => view.status === "waiting");
    need(waiting.players.length === 2 && !waiting.state && waiting.options.startAt > waiting.now,
      "Scheduled room exposed a board before its start time");
    note("Scheduled event waited with two occupied seats");
  }
  const view = await table.wait("event game start", (current) => current.status === "active");
  need(view.players.length === 2 && view.options.event === event && view.now >= view.options.startAt && view.series.target === 7,
    "Event lost its room settings or started early");
  note(event === "scheduled" ? "Scheduled event started when due" : "Sit-and-go started when full");
  table.close();
  await rooms.leave(match.room);
}

onStart(() => {
  void (async () => {
    const info = player();
    need(info, "Fixture needs a signed-in mock player");
    const host = info.username === "alpha";
    const rival = await playRanked(info.userId, host);
    const match = await privateSession(host, rival, { days: 3, target: 5 });
    await playCorrespondence(info.userId, match.session, match.room, host);
    await rooms.leave(match.room);
    await playEvent(host, rival, "sit-and-go");
    await playEvent(host, rival, "scheduled");
    note("Two-player platform checks complete");
  })().catch((error) => {
    note(`Fixture failed: ${String(error)}`);
    console.error(error);
  });
});

onRender(() => notices.forEach((line, i) => text(line, 24, 24 + i * 26, { size: 16 })));

import type { JsonValue } from "starhermit:engine";
import {
  connectGame, friends, gameInfo, matchmaking, onPlayerChange, player, rooms, serverNow, sessions,
  type Friend, type GameSocket, type GameStats, type MatchTicket, type Room, type RoomInvite, type RoomSocket,
  type Session, type SessionInvite,
} from "starhermit:platform";
import type * as Match from "../js/match.js";
import { currentLocale } from "./i18n.ts";
import type { Ev, State } from "./main.ts";

export type TableCommand = {
  type: "roll" | "move" | "pass" | "double" | "accept" | "decline" | "concede" | "ready";
  from?: number | "rail";
  to?: number | "off";
  die?: number;
};

export type RoomEvent = "scheduled" | "sit-and-go" | null;
export type RoomOptions = { target: number; days: number; speed: string; variant: string | null; event: RoomEvent; startAt: number };

export interface TableView {
  type: "bearing-table";
  version: number;
  status: "waiting" | "active" | "between" | "complete";
  options: Omit<RoomOptions, "variant"> & { rated: boolean; variant?: string | null };
  players: { id: string; name: string }[];
  series: ReturnType<typeof Match.createMatch>;
  ratings?: [number, number] | null;
  state: State | null;
  ready: [boolean, boolean];
  events: Ev[];
  clock: (NonNullable<ReturnType<typeof Match.createClock>> & { at: number }) | null;
  deadline: number | null;
  now: number;
  replay?: { cfg: State["cfg"]; commands: Parameters<typeof Match.unpackOnlineCommand>[0][] };
}

const POLL_MS = 4000;
const ROOM_POLL_MS = 650;
const RESPONSE_MS = 3000;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let roomPollTimer: ReturnType<typeof setTimeout> | null = null;
let roomSocket: RoomSocket | null = null;
let lobbyGeneration = 0;
let roomWatchGeneration = 0;
let openSession: ((id: string) => void) | null = null;
let lastRoomSession: string | null = null;
let lastQueueSession: string | null = null;
let lastExpiredTicket: string | null = null;
let queueRevision = 0;
let nextRoomStartAt = 0;
let autoStarting = false;
let latestRating: { userId: string; elo: number } | null = null;

export const lobby = {
  active: [] as Session[],
  incoming: [] as SessionInvite[],
  outgoing: [] as SessionInvite[],
  roomInvites: [] as RoomInvite[],
  contacts: [] as Friend[],
  room: null as Room | null,
  stats: null as GameStats | null,
  busy: false,
  loading: false,
  searching: false,
  notice: "" as "" | "online.failed" | "online.inviteSent" | "online.codeCopied" | "online.scheduleInvalid" | "online.searchEnded",
};

function clearRoom(): void {
  roomWatchGeneration++;
  if (roomPollTimer !== null) clearTimeout(roomPollTimer);
  roomPollTimer = null;
  const old = roomSocket;
  roomSocket = null;
  lobby.room = null;
  old?.close();
}

export function leaveLobby(): void {
  lobbyGeneration++;
  openSession = null;
  if (pollTimer !== null) clearTimeout(pollTimer);
  pollTimer = null;
  clearRoom();
  lobby.busy = false;
  lobby.searching = false;
}

export function enterLobby(open: (id: string) => void): void {
  leaveLobby();
  openSession = open;
  Object.assign(lobby, {
    active: [], incoming: [], outgoing: [], roomInvites: [], contacts: [],
    room: null, stats: null, busy: false, loading: Boolean(player()), searching: false, notice: "",
  });
  if (player()) void refreshLobby(lobbyGeneration);
}

onPlayerChange((signedIn) => {
  if (openSession) enterLobby(openSession);
  if (!signedIn) closeTable();
});

function matched(id: string): void {
  lobby.searching = false;
  lastQueueSession = id;
  openSession?.(id);
}

function observeTicket(ticket: MatchTicket | null): boolean {
  const wasSearching = lobby.searching;
  lobby.searching = ticket?.status === "queued";
  if (ticket?.status === "matched" && ticket.sessionId && ticket.sessionId !== lastQueueSession) {
    matched(ticket.sessionId);
    return true;
  }
  if (ticket?.status === "expired" && ticket.ticketId !== lastExpiredTicket) {
    lastExpiredTicket = ticket.ticketId;
    lobby.notice = "online.searchEnded";
  } else if (!ticket && wasSearching) lobby.notice = "online.searchEnded";
  return false;
}

async function refreshLobby(token: number): Promise<void> {
  const queuedAt = queueRevision;
  const results = await Promise.allSettled([
    sessions.list(), sessions.invites(), friends.list(), rooms.invites(), rooms.mine(), matchmaking.ticket(), gameInfo(),
  ] as const);
  if (token !== lobbyGeneration) return;
  const [games, invites, contacts, roomInvites, room, ticket, info] = results;
  lobby.loading = false;
  if (games.status === "fulfilled") lobby.active = games.value.filter((item) => item.status === "active" && item.players.length === 2);
  if (invites.status === "fulfilled") {
    lobby.incoming = invites.value.incoming.filter((invite) => invite.status.toLowerCase() === "pending");
    lobby.outgoing = invites.value.outgoing.filter((invite) => invite.status.toLowerCase() === "pending");
  }
  if (contacts.status === "fulfilled") lobby.contacts = contacts.value;
  if (roomInvites.status === "fulfilled") lobby.roomInvites = roomInvites.value;
  if (info.status === "fulfilled") {
    const prior = latestRating?.userId === player()?.userId ? latestRating?.elo : undefined;
    const stats = info.value.me;
    const hasResults = !!(stats?.wins || stats?.losses || stats?.draws);
    const rating = stats?.elo === 1200 && !hasResults ? undefined : stats?.elo;
    lobby.stats = { ...stats, elo: rating ?? prior ?? 1500 };
  }
  if (results.every((item) => item.status === "rejected")) lobby.notice = "online.failed";
  if (!lobby.busy && queuedAt === queueRevision && ticket.status === "fulfilled" && observeTicket(ticket.value)) return;
  if (!lobby.busy && !lobby.room && room.status === "fulfilled" && room.value && room.value.status !== "closed") adoptRoom(room.value, false);
  if (token === lobbyGeneration) pollTimer = setTimeout(() => { void refreshLobby(token); }, POLL_MS);
}

async function runLobby(action: (current: () => boolean) => Promise<void>): Promise<void> {
  if (!openSession || lobby.busy || !player()) return;
  const token = lobbyGeneration;
  const current = () => token === lobbyGeneration;
  lobby.busy = true;
  lobby.notice = "";
  try { await action(current); }
  catch { if (current()) lobby.notice = "online.failed"; }
  finally {
    if (current()) {
      lobby.busy = false;
      maybeStartRoom();
    }
  }
}

export function queueRanked(): void {
  void runLobby(async (current) => {
    queueRevision++;
    try {
      const ticket = await matchmaking.enqueue(["duel"]);
      if (current()) observeTicket(ticket);
    } finally { queueRevision++; }
  });
}

export function cancelRanked(): void {
  void runLobby(async (current) => {
    queueRevision++;
    try {
      await matchmaking.cancel();
      if (current()) lobby.searching = false;
    } finally { queueRevision++; }
  });
}

export function inviteCorrespondence(userId: string): void {
  void runLobby(async (current) => {
    const invite = await sessions.invite(userId);
    if (!current()) return;
    lobby.outgoing = [...lobby.outgoing.filter((item) => item.to !== userId), invite];
    lobby.notice = "online.inviteSent";
  });
}

export function answerSessionInvite(id: string, accepted: boolean): void {
  void runLobby(async (current) => {
    let sessionId: string | null = null;
    if (accepted) sessionId = await sessions.acceptInvite(id);
    else await sessions.declineInvite(id);
    if (!current()) return;
    lobby.incoming = lobby.incoming.filter((invite) => invite.inviteId !== id);
    if (sessionId) openSession?.(sessionId);
  });
}

export function openSavedMatch(id: string): void { openSession?.(id); }

export function roomOptions(room: Room | null): Partial<RoomOptions> {
  const metadata = room?.metadata;
  return metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata as Partial<RoomOptions> : {};
}

function observeRoom(room: Room, openPlaying: boolean): void {
  if (room.status === "closed") {
    clearRoom();
    return;
  }
  if (!room.gameSessionId && lobby.room?.id === room.id && lobby.room.gameSessionId) return;
  lobby.room = room;
  const id = room.gameSessionId;
  if (openPlaying && id && id !== lastRoomSession) {
    lastRoomSession = id;
    openSession?.(id);
    return;
  }
  if (!openPlaying && id) lastRoomSession = id;
  maybeStartRoom();
}

function watchRoom(id: string): void {
  const token = roomWatchGeneration;
  const current = () => token === roomWatchGeneration && lobby.room?.id === id && !lobby.room.gameSessionId;
  const delay = () => lobby.room?.status === "open" && lobby.room.participants.length === 2 ? ROOM_POLL_MS : POLL_MS;
  const refresh = async (): Promise<void> => {
    if (!current()) return;
    try {
      const room = await rooms.get(id);
      if (current() && room && room.revision >= lobby.room!.revision) observeRoom(room, true);
    } catch { /* the room socket or a later read can still deliver its state */ }
    if (current()) roomPollTimer = setTimeout(() => { void refresh(); }, delay());
  };
  roomPollTimer = setTimeout(() => { void refresh(); }, delay());
}

function adoptRoom(room: Room, openPlaying = true): void {
  clearRoom();
  nextRoomStartAt = 0;
  autoStarting = false;
  observeRoom(room, openPlaying);
  if (!openSession || lobby.room?.id !== room.id || room.status === "playing" || room.status === "closed") return;
  watchRoom(room.id);
  try {
    const socket = rooms.connect(room.id);
    roomSocket = socket;
    socket.on("roster", (next) => { if (socket === roomSocket) observeRoom(next, true); });
    socket.on("stopped", () => { if (socket === roomSocket) roomSocket = null; });
  } catch { /* polling still refreshes the room */ }
}

function maybeStartRoom(): void {
  const room = lobby.room;
  if (!room || room.status !== "open" || room.hostUserId !== player()?.userId ||
      room.participants.filter((seat) => !seat.isAi).length !== 2 ||
      lobby.busy || autoStarting || Date.now() < nextRoomStartAt) return;
  void startRoom(room);
}

async function startRoom(room: Room): Promise<void> {
  const token = lobbyGeneration;
  autoStarting = true;
  try {
    const started = await rooms.start(room.id);
    if (token === lobbyGeneration && lobby.room?.id === room.id) observeRoom(started, true);
  } catch (error) {
    if (token !== lobbyGeneration || lobby.room?.id !== room.id) return;
    const retryAfter = Number((error as { retryAfter?: number } | null)?.retryAfter) || 2;
    nextRoomStartAt = Date.now() + retryAfter * 1000;
  } finally {
    if (token === lobbyGeneration && lobby.room?.id === room.id) autoStarting = false;
  }
}

export function createPrivateRoom(options: RoomOptions): void {
  void runLobby(async (current) => {
    const room = await rooms.create({
      teamCount: 2, seatsPerTeam: 1, isVisible: false, joinInProgress: false,
      backfillAiPlayers: false, metadata: options,
    });
    if (current()) adoptRoom(room, false);
    const opened = room.status === "lobby" ? await rooms.open(room.id) : room;
    if (current()) adoptRoom(opened);
  });
}

export function openPrivateRoom(): void {
  const room = lobby.room;
  if (room?.status !== "lobby") return;
  void runLobby(async (current) => {
    const opened = await rooms.open(room.id);
    if (current()) observeRoom(opened, true);
  });
}

export function joinPrivateRoom(rawCode: string): void {
  const code = rawCode.trim();
  if (!code) return;
  void runLobby(async (current) => {
    const room = await rooms.joinByCode(code);
    if (current()) adoptRoom(room);
  });
}

export function inviteToRoom(userId: string): void {
  const id = lobby.room?.id;
  if (!id) return;
  void runLobby(async (current) => {
    await rooms.invite(id, userId);
    if (current()) lobby.notice = "online.inviteSent";
  });
}

export function answerRoomInvite(id: string, accepted: boolean): void {
  void runLobby(async (current) => {
    let room: Room | null = null;
    if (accepted) room = await rooms.acceptInvite(id);
    else await rooms.declineInvite(id);
    if (!current()) return;
    lobby.roomInvites = lobby.roomInvites.filter((invite) => invite.id !== id);
    if (room) adoptRoom(room);
  });
}

export function leavePrivateRoom(): void {
  const id = lobby.room?.id;
  if (!id) return;
  void runLobby(async (current) => {
    await rooms.leave(id);
    if (current()) clearRoom();
  });
}

export function platformNow(): number { return serverNow() ?? Date.now(); }

const localizedTime = new Map<string, Intl.DateTimeFormat>();
export function formatOnlineTime(ms: number): string {
  const locale = currentLocale();
  try {
    let formatter = localizedTime.get(locale);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat(locale, {
        month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short",
      });
      localizedTime.set(locale, formatter);
    }
    return formatter.format(ms);
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  }
}

export const link = { view: null as TableView | null, connected: false, pending: false, id: null as string | null };
let tableSocket: GameSocket | null = null;
let response: ReturnType<typeof setTimeout> | null = null;
let inFlightVersion = -1;

function clearResponse(): void {
  if (response !== null) clearTimeout(response);
  response = null;
  link.pending = false;
  inFlightVersion = -1;
}

export function closeTable(): void {
  const old = tableSocket;
  tableSocket = null;
  clearResponse();
  Object.assign(link, { view: null, connected: false, id: null });
  old?.close();
}

export function syncTable(): void {
  const socket = tableSocket;
  if (socket?.state === "open") socket.sendCommand({ type: "sync" });
}

export function connectTable(id: string, onView: (view: TableView, seat: number) => void, onError: (terminal: boolean) => void): void {
  closeTable();
  link.id = id;
  let socket: GameSocket;
  try { socket = connectGame(id); }
  catch { onError(true); return; }
  tableSocket = socket;
  const current = () => tableSocket === socket;
  const sync = () => { if (current()) socket.sendCommand({ type: "sync" }); };
  const stopped = () => {
    if (!current()) return;
    clearResponse();
    link.connected = false;
    if (link.view?.status !== "complete") onError(true);
  };
  socket.on("open", sync);
  socket.on("disconnected", () => {
    if (!current()) return;
    link.connected = false;
    clearResponse();
  });
  socket.on("resumed", sync);
  socket.on("stopped", stopped);
  socket.on("abandoned", stopped);
  socket.on("error", () => {
    if (!current()) return;
    const commandPending = link.pending;
    clearResponse();
    if (commandPending) sync();
    onError(false);
  });
  socket.on("game", (data: JsonValue) => {
    if (!current() || !data || typeof data !== "object" || Array.isArray(data) || data.type !== "bearing-table") return;
    const incoming = data as unknown as TableView;
    if (!Array.isArray(incoming.players) || !Number.isInteger(incoming.version) ||
        (link.view && link.view.version > incoming.version)) return;
    const account = player()?.userId;
    const seat = incoming.players.findIndex((person) => person.id === account);
    if (!account || seat < 0) return;
    // Platform socket frames are frozen. The move search needs a writable
    // board for the speculative plays it restores before returning.
    const view = { ...incoming, state: incoming.state && JSON.parse(JSON.stringify(incoming.state)) };
    const elo = view.ratings?.[seat];
    if (typeof elo === "number") latestRating = { userId: account, elo };
    if (view.version > inFlightVersion) clearResponse();
    link.view = view;
    link.connected = true;
    onView(view, seat);
  });
}

export function sendTable(command: TableCommand): boolean {
  const socket = tableSocket, view = link.view;
  if (!socket || !view || !link.connected || link.pending ||
      view.status !== (command.type === "ready" ? "between" : "active")) return false;
  if (!socket.sendCommand({ ...command, version: view.version })) return false;
  link.pending = true;
  inFlightVersion = view.version;
  response = setTimeout(() => {
    clearResponse();
    if (tableSocket === socket) socket.sendCommand({ type: "sync" });
  }, RESPONSE_MS);
  return true;
}

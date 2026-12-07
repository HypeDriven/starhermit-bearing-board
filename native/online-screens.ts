import { clipboard } from "starhermit:engine";
import { player, requestSignIn } from "starhermit:platform";
import * as ui from "starhermit:ui";
import * as Match from "../js/match.js";
import * as Rules from "../js/rules.js";
import { t } from "./i18n.ts";
import { localizedStyle as localStyle } from "./l10n/font.ts";
import { fmtClock, variantName } from "./names.ts";
import * as Online from "./online.ts";

const TARGETS = Match.MATCH_TARGETS.filter((n) => n > 0);
const VARIANTS = [null, ...Object.keys(Rules.VARIANTS)];
const SPEEDS = Object.keys(Match.CLOCKS) as (keyof typeof Match.CLOCKS)[];
const EVENTS = [null, "sit-and-go", "scheduled"] as const;
const DAY_MS = 86_400_000;
const form = { code: "", event: 0, target: 1, variant: 0, days: 0, clock: 0, start: "" };
const tabs = [
  { id: "matches", label: "online.matches" }, { id: "invites", label: "online.invites" }, { id: "room", label: "online.private" },
] as const;
let tab: (typeof tabs)[number]["id"] = "matches";
function action(id: string, label: string, width: number | null, fn: () => void, primary = false): void {
  const style = primary ? ["btn", "btn-primary"] : ["btn"];
  if (ui.style(...localStyle(width ? [...style, { width }] : style)).id(id).button(label, { disabled: Online.lobby.busy })) fn();
}

function group(id: string, title: string, width: number, draw: (inner: number) => void): void {
  ui.column(id, () => {
    ui.style(localStyle("section-title")).label(title);
    draw(width - 38);
  }, { style: "section", width, spacing: 8 });
}

function select(id: string, label: string, width: number, choice: number, choices: string[]): number {
  ui.style(localStyle("field-label")).label(label);
  return ui.style(localStyle({ maxWidth: width })).id(id).select(label, choice, choices);
}

function choice(label: string, id: string, width: number, accept: () => void, decline: () => void): void {
  ui.column(id, () => {
    ui.paragraph(label, width);
    ui.row(`${id}-choices`, () => {
      const each = (width - 8) / 2;
      action(`${id}-accept`, t("btn.accept"), each, accept, true);
      action(`${id}-decline`, t("btn.decline"), each, decline);
    }, { width, spacing: 8 });
  }, { width, spacing: 5 });
}

function contactName(id: string): string {
  return Online.lobby.contacts.find((contact) => contact.userId === id)?.username ?? id;
}

function matches(width: number): void {
  const { active, loading } = Online.lobby;
  if (!active.length) {
    if (!loading) ui.paragraph(t("online.noMatches"), width);
    return;
  }
  const myId = player()?.userId;
  group("online-games", t("online.matches"), width, (inner) => {
    for (const match of active) {
      const rival = match.players.find((seat) => seat.userId !== myId)?.username;
      const turn = t(match.myTurn ? "online.yourTurn" : "online.waitTurn");
      action(`online-game-${match.sessionId}`, rival ? `${rival} · ${turn}` : turn, inner, () => Online.openSavedMatch(match.sessionId), match.myTurn);
      if (match.deadline) ui.paragraph(t("online.deadline", { time: Online.formatOnlineTime(match.deadline) }), inner);
    }
  });
}

function invitations(width: number): void {
  const { contacts, incoming, loading, outgoing, roomInvites } = Online.lobby;
  if (outgoing.length || incoming.length || roomInvites.length) group("online-invites", t("online.invites"), width, (inner) => {
    for (const invite of incoming) {
      choice(t("online.inviteFrom", { player: contactName(invite.from) }), `table-invite-${invite.inviteId}`, inner,
        () => Online.answerSessionInvite(invite.inviteId, true), () => Online.answerSessionInvite(invite.inviteId, false));
    }
    for (const invite of roomInvites) {
      choice(t("online.roomInviteFrom", { player: invite.fromUsername }), `room-invite-${invite.id}`, inner,
        () => Online.answerRoomInvite(invite.id, true), () => Online.answerRoomInvite(invite.id, false));
    }
    for (const invite of outgoing) ui.paragraph(t("online.invitePending", { player: contactName(invite.to) }), inner);
  });
  if (contacts.length) group("online-correspondence", t("online.correspondence"), width, (inner) => {
    for (const friend of contacts) {
      if (outgoing.some((invite) => invite.to === friend.userId)) continue;
      action(`online-invite-${friend.userId}`, t("online.invite", { player: friend.username }), inner, () => Online.inviteCorrespondence(friend.userId));
    }
  });
  if (!(outgoing.length || incoming.length || roomInvites.length || contacts.length || loading)) ui.paragraph(t("online.noInvites"), width);
}

function startTime(raw: string, now: number): number | null {
  if (!raw.trim()) return now + 15 * 60_000;
  const value = raw.trim().replace(" ", "T");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const ms = Date.parse(value + "Z");
  if (!Number.isFinite(ms) || ms <= now || ms > now + 30 * DAY_MS || new Date(ms).toISOString().slice(0, 16) !== value) return null;
  return ms;
}

function submitRoom(): void {
  const event = EVENTS[form.event] ?? null;
  const now = Online.platformNow();
  const startAt = event === "scheduled" ? startTime(form.start, now) : now;
  if (startAt === null) {
    Online.lobby.notice = "online.scheduleInvalid";
    return;
  }
  Online.createPrivateRoom({
    target: TARGETS[form.target] ?? 3, days: form.days,
    speed: form.days ? "open" : (SPEEDS[form.clock] ?? "open"),
    variant: VARIANTS[form.variant] ?? null, event, startAt,
  });
}

function roomSetup(width: number): void {
  form.code = ui.textField("online-room-code", form.code, { width, maxChars: 32, placeholder: t("online.joinCode") });
  const join = () => { Online.joinPrivateRoom(form.code); };
  if (ui.submitted("online-room-code")) join();
  action("online-room-join", t("online.join"), width, join);
  form.event = select("online-room-mode", t("online.roomMode"), width, form.event,
    [t("online.roomMatch"), t("online.sitGo"), t("online.scheduled")]);
  form.variant = select("online-room-variant", t("setup.ruleset"), width, form.variant,
    VARIANTS.map((key) => variantName(key ?? "duel")));
  form.target = select("online-room-target", t("table.target"), width, form.target, TARGETS.map((n) => t("table.points", { n })));
  form.days = select("online-room-days", t("online.turnTime"), width, form.days,
    [t("online.live"), t("online.day"), t("online.days", { n: 2 }), t("online.days", { n: 3 })]);
  if (!form.days) {
    const choices = SPEEDS.map((key) => {
      const rule = Match.CLOCKS[key];
      const label = t(`table.clock.${key}`);
      return rule.reserve ? t("table.clockOption", { label, time: fmtClock(rule.reserve), delay: rule.delay / 1000 }) : label;
    });
    form.clock = select("online-room-clock", t("table.clock"), width, form.clock, choices);
  }
  if (EVENTS[form.event] === "scheduled") {
    ui.style(localStyle("field-label")).label(t("online.startTime"));
    form.start = ui.textField("online-room-time", form.start, { width, maxChars: 16, placeholder: t("online.startOptional") });
    ui.paragraph(t("online.scheduleDefault"), width);
    if (ui.submitted("online-room-time")) submitRoom();
  }
  action("online-room-create", t("online.createRoom"), width, submitRoom, true);
}

function privateRoom(width: number): void {
  const { room, contacts } = Online.lobby;
  group("online-private", t("online.private"), width, (inner) => {
    if (!room) { roomSetup(inner); return; }
    const options = Online.roomOptions(room);
    if (options.event === "scheduled" && typeof options.startAt === "number") {
      ui.paragraph(t("online.startsAt", { time: Online.formatOnlineTime(options.startAt) }), inner);
    }
    ui.paragraph(t("online.seats", { n: room.participants.length }), inner);
    for (const seat of room.participants) ui.paragraph(seat.displayName || seat.username, inner);
    if (room.gameSessionId) {
      const id = room.gameSessionId;
      action("online-room-open", t("online.openMatch"), inner, () => Online.openSavedMatch(id), true);
      action("online-room-leave-playing", t("online.leaveRoom"), inner, Online.leavePrivateRoom);
      return;
    }
    if (room.status === "lobby" && room.hostUserId === player()?.userId) {
      action("online-room-open-lobby", t("online.openRoom"), inner, Online.openPrivateRoom, true);
    }
    if (room.joinCode) {
      const code = room.joinCode;
      ui.paragraph(t("online.code", { code }), inner);
      action("online-room-copy", t("online.copyCode"), inner, () => {
        try { clipboard.writeText(code); Online.lobby.notice = "online.codeCopied"; }
        catch { Online.lobby.notice = "online.failed"; }
      });
    }
    for (const friend of contacts) {
      if (room.participants.some((seat) => seat.userId === friend.userId)) continue;
      action(`online-room-invite-${friend.userId}`, t("online.invite", { player: friend.username }), inner, () => Online.inviteToRoom(friend.userId));
    }
    action("online-room-leave", t("online.leaveRoom"), inner, Online.leavePrivateRoom);
  });
}

export function drawLobby(width: number): void {
  ui.style(localStyle("page-title")).label(t("online.title"));
  if (!player()) {
    ui.paragraph(t("online.signInLine"), width);
    action("online-sign-in", t("starhermit.signIn"), Math.min(384, width), () => { void requestSignIn().catch(() => undefined); }, true);
    return;
  }
  const { loading, notice, searching, stats } = Online.lobby;
  ui.row("online-tabs", () => {
    for (const item of tabs) action(`online-tab-${item.id}`, t(item.label), null, () => { tab = item.id; }, item.id === tab);
  }, { width, gap: 8, wrap: true });
  if (loading) ui.paragraph(t("online.loading"), width);
  if (notice) ui.paragraph(t(notice), width);
  if (tab === "invites") { invitations(width); return; }
  if (tab === "room") { privateRoom(width); return; }
  group("online-ranked", t("online.ranked"), width, (inner) => {
    if (stats) ui.paragraph(t("online.rating", { n: stats.elo ?? 1500 }), inner);
    if (searching) {
      ui.paragraph(t("online.searching"), inner);
      action("online-cancel", t("online.cancel"), inner, Online.cancelRanked);
    } else action("online-find", t("online.find"), inner, Online.queueRanked, true);
  });
  matches(width);
}

import { bindings } from "starhermit:input";
import { localizedStyle as __l10nStyle } from "./l10n/font.ts";
import { localizedDrawOptions as __l10nDrawOptions } from "./l10n/font.ts";
// localization-runtime:attached
import { openLocalizedOptions as __l10nOptions } from "./l10n/menu.ts";
// The browser build's DOM shell (index.html + css/main.css + the screens
// js/main.js built) as starhermit:ui, built every frame: the HUD strip
// (objective, turn indicator, dice, Pause), the Objective / Progress rail,
// the Table rail with the players, the action tray, the lesson card, the
// stakes and pause dialogs, toasts, and the full-window screens (title,
// Journey, Learn, Challenges, Practice setup, results, settings, help) over
// the faint board. The browser's media queries are the layouts below, picked
// by the window's logical size: desktop (≥ 1024: both rails), tablet
// (768–1023: narrower rails), portrait (< 768: no rails, the objective on its
// own line, smaller dice, a full-width tray) and short landscape (height
// ≤ 500: only the Table rail, the tray beside it). The board is framed in
// what the HUD leaves (render.frameBoard), as the browser build fitted it to
// its safe rectangle.
// The browser build's DOM shell (index.html + css/main.css + the screens
// js/main.js built) as starhermit:ui, built every frame: the HUD strip
// (objective, turn indicator, dice, Pause), the Objective / Progress rail,
// the Table rail with the players, the action tray, the lesson card, the
// stakes and pause dialogs, toasts, and the full-window screens (title,
// Journey, Learn, Challenges, Practice setup, results, settings, help) over
// the faint board. The browser's media queries are the layouts below, picked
// by the window's logical size: desktop (≥ 1024: both rails), tablet
// (768–1023: narrower rails), portrait (< 768: no rails, the objective on its
// own line, smaller dice, a full-width tray) and short landscape (height
// ≤ 500: only the Table rail, the tray beside it). The board is framed in
// what the HUD leaves (render.frameBoard), as the browser build fitted it to
// its safe rectangle.
import { frame } from "starhermit:engine";
import { bindingLabel } from "starhermit:input";
import { requestSignIn } from "starhermit:platform";
import * as draw from "starhermit:draw";
import * as ui from "starhermit:ui";
import * as Rules from "../js/rules.js";
import * as Content from "../js/content.js";
import * as AI from "../js/ai.js";
import * as Match from "../js/match.js";
import * as Tactics from "../js/tactics.js";
import * as render from "./render.ts";
import * as platform from "./platform.ts";
import * as Online from "./online.ts";
import { drawLobby } from "./online-screens.ts";
import { plain, t } from "./i18n.ts";
import { achDesc, achLabel, aiLabel, defBlurb, defName, fmtClock, starsText, themeLabel, variantName, type Def } from "./names.ts";
import {
  answerCube, app, closeSubscreen, copyInvite, copyReplay, cubeOpen, finishLesson, go, hint, leaveTable, legalNow, legalOrigins,
  masteryTitle, nextContent, offerStakes, openFromPause, openFromTitle, pass, pauseGame, playNow, profileName, restartTable,
  resetTutorials, resumeGame, resumeSnapshot, retry, roll, savedSnapshot, seatColor, seatName, setSetting, showTitle,
  answerQuiz, closeReview, continueMatch, openQuiz, openReview, recentReviews, skipAnim, startDaily, startGame, starsFor, undoMove, wipeProgress,
  concedeOnline, openOnline,
} from "./main.ts";

/** Runs `fn` once this frame's UI is built (for actions that end the table being drawn). */
function later(fn: () => void): void { queueMicrotask(fn); }

// ------------------------------------------------------------------ layout
interface Layout { lw: number; lh: number; sc: number; mode: "desktop" | "tablet" | "portrait" | "short"; railW: number }
function layoutNow(): Layout {
  const v = ui.viewport!();
  const lw = Math.max(1, v.width), lh = Math.max(1, v.height), sc = v.scale;
  const short = lh <= 500 && lw > lh;
  const mode = short ? "short" : lw >= 1024 ? "desktop" : lw >= 768 ? "tablet" : "portrait";
  return { lw, lh, sc, mode, railW: mode === "desktop" ? 240 : mode === "tablet" ? 200 : 176 };
}
const GAP = 8;

/** Button rows that wrap as the browser's flex-wrap did (the engine's wrapping row); `fill`
 * stretches each line's buttons, which needs the lines, so that case still packs them here. */
function flow(id: string, items: { label: string; w?: number; build: (w: number | undefined) => void }[], width: number, opts: { fill?: boolean; justify?: ui.Layout["justify"] } = {}): ui.Rect {
  if (!opts.fill) return ui.row(id, () => { for (const it of items) it.build(undefined); }, { wrap: true, width, gap: GAP, justify: opts.justify ?? "center" });
  const L = layoutNow();
  const rows: (typeof items)[] = [[]];
  let used = 0;
  for (const it of items) {
    const w = it.w ?? ui.measureText(it.label, { kind: "button", style: "btn" }).width / L.sc + 2;
    if (used > 0 && used + GAP + w > width) { rows.push([]); used = 0; }
    rows[rows.length - 1]!.push({ ...it, w });
    used += (used > 0 ? GAP : 0) + w;
  }
  return ui.column(id, () => {
    rows.forEach((row, n) => {
      // Stretched rows share the width equally when every button fits its share, else by their widths.
      const share = (width - GAP * (row.length - 1)) / row.length;
      const used = row.reduce((a, it) => a + it.w!, 0) + GAP * (row.length - 1);
      const each = (it: { w?: number }): number | undefined => (row.every((r) => r.w! <= share) ? share : it.w! + (width - used) / row.length);
      ui.row(`${id}-${n}`, () => { for (const it of row) it.build(each(it)); }, { spacing: GAP, justify: opts.justify ?? "center", width });
    });
  }, { spacing: GAP, width });
}
function btn(label: string, id: string, cls: (string | false | undefined)[] = [], opts: ui.ButtonOptions = {}, width?: number): boolean {
  const styles: (string | ui.Style)[] = ["btn", ...cls.filter((c): c is string => !!c)];
  if (width) styles.push({ width });
  return ui.style(...__l10nStyle(styles)).id(id).button(label, opts);
}

/** A modal card (the browser's .bb-modal veil + .bb-card); `back` runs on
 * Escape / East (not on the frame it opened). */
const openedAt = new Map<string, number>();
function card(key: string, title: string, L: Layout, build: (inner: number) => void, back?: () => void): void {
  const f = frame();
  if (!openedAt.has(key)) openedAt.set(key, f.frame);
  const w = Math.min(416, L.lw * 0.92);
  const inner = w - 48;
  const open = ui.dialog(key, title, true, () => {
    ui.column(`${key}-body`, () => build(inner), { width: inner, spacing: 10, align: "stretch" });
  });
  if (!open && back && openedAt.get(key) !== f.frame) back();
}
function closedCards(keep: string[]): void { for (const k of [...openedAt.keys()]) if (!keep.includes(k)) openedAt.delete(k); }

// ------------------------------------------------------------------ entry
function drawScreensImmediate(): void {
  const L = layoutNow();
  if (app.phase === "game" && app.session) drawGame(L);
  else if (app.phase === "review" && app.study) reviewScreen(L);
  else if (app.phase === "quiz" && app.quiz) quizScreen(L);
  else {
    closedCards([]);
    const f = frame();
    if (f.width > 2 && f.height > 2) render.frameBoard({ x: 0, y: 0, w: f.width, h: f.height }, f.width, f.height);
    drawPage(L);
  }
}

// ------------------------------------------------------------------ the table HUD
function objectiveText(): string {
  const s = app.session!, st = s.state, def = s.def;
  const goals = (def.goals || {}) as Record<string, number | boolean>;
  const bits: string[] = [];
  if (goals.maxTurns) bits.push(t("hud.goalTurns", { n: Number(goals.maxTurns), cur: st.turnNum }));
  if (goals.minHits) bits.push(t("hud.goalHits", { n: Number(goals.minHits) }));
  if (goals.maxTimeSec) bits.push(t("hud.goalTime", { t: fmtClock(s.thinkingNow()), n: Math.round(Number(goals.maxTimeSec) * app.settings.timingAssist / 60) }));
  const moveLimit = (def.options as { moveLimit?: number } | undefined)?.moveLimit;
  if (moveLimit) bits.push(t("hud.moveLimit", { n: moveLimit }));
  if (s.series && !s.online) bits.push(matchLine(s.series));
  return t("hud.objective", { name: defName(def) }) + (bits.length ? " · " + bits.join(" · ") : "");
}

function matchLine(series: NonNullable<NonNullable<typeof app.session>["series"]>): string {
  return t("table.matchLine", { game: series.game, target: series.target, first: series.scores[0]!, second: series.scores[1]! });
}
function turnText(): string {
  const s = app.session!, st = s.state;
  if (s.over) return t("turn.over");
  if (st.phase === "cube") return t("turn.answers", { who: seatName((st.cube.pending.by + 1) % st.cfg.players) });
  return st.phase === "roll" ? t("turn.roll", { who: seatName(st.active) }) : t("turn.move", { who: seatName(st.active) });
}

function cubeSummary(st: NonNullable<typeof app.session>["state"]): string {
  const who = st.cube.owner === -1 ? t("table.cubeCentered") : seatName(st.cube.owner);
  return t("table.cubeOwner", { n: st.cube.value, who });
}

function dice(small: boolean): void {
  const st = app.session!.state;
  ui.row("dice", () => {
    if (!st.dice.length) { ui.style(__l10nStyle("dice-none")).label(t("dice.none")); return; }
    // Doubles grant four moves, so four dice show; a die is spent once movesLeft lacks it.
    const doubles = st.dice[0] === st.dice[1];
    const faces: number[] = doubles ? [st.dice[0], st.dice[0], st.dice[0], st.dice[0]] : st.dice.slice();
    const remaining: number[] = st.movesLeft.slice();
    faces.forEach((d, i) => {
      const at = remaining.indexOf(d);
      const used = at < 0;
      if (!used) remaining.splice(at, 1);
      const size = small ? 30 : 36;
      ui.id(`die-${i}`).widget(t(used ? "die.used" : "die.aria", { n: d }), {
        role: "image", size: { width: size, height: size },
        draw: (r, s) => {
          const k = s.scale;
          const alpha = used ? 0.35 : 1;
          const face = s.highContrast ? s.colors.background : `rgba(242,234,214,${alpha})`;
          const ink = s.highContrast ? s.colors.text : `rgba(42,28,16,${alpha})`;
          if (doubles && !used) draw.roundRect(r.x - 3 * k, r.y - 3 * k, r.width + 6 * k, r.height + 6 * k, 10 * k, "#d8b25c");
          draw.roundRect(r.x, r.y, r.width, r.height, 8 * k, face);
          draw.rect(r.x + 2 * k, r.y + r.height - 3 * k, r.width - 4 * k, 3 * k, [0, 0, 0, 0.25 * alpha]);
          draw.text(String(d), r.x + r.width / 2, r.y + r.height / 2 - (small ? 10 : 13) * k, __l10nDrawOptions({ size: (small ? 17 : 21.6) * k, color: ink, align: "center", weight: "800" }));
        },
      });
    });
  }, { style: "dice-tray", spacing: 6, align: "center" });
}

function hudTop(L: Layout): ui.Rect {
  const width = L.lw - 24;
  const pauseW = 52;
  const diceW = ((): number => {
    const st = app.session!.state;
    if (!st.dice.length) return ui.measureText(t("dice.none"), { style: "dice-none" }).width / L.sc + 16;
    const n = st.dice[0] === st.dice[1] ? 4 : st.dice.length;
    return n * ((L.mode === "portrait" ? 30 : 36) + 6) + 10;
  })();
  const turn = turnText();
  const naturalTurnW = ui.measureText(turn, { style: ["hud-chip", "turn"] }).width / L.sc + 4;
  const turnW = app.session?.online ? Math.min(naturalTurnW, Math.max(60, width - diceW - pauseW - GAP * 3)) : naturalTurnW;
  const objText = objectiveText();
  const objNatural = ui.measureText(objText, { style: ["hud-chip", "objective"] }).width / L.sc + 4;
  const rest = turnW + diceW + pauseW + GAP * 3;
  // The objective takes what is left (at most 70ch); on a phone it gets its own line.
  const ownLine = L.mode === "portrait" || width - rest < 220;
  const objW = ownLine ? width : Math.min(objNatural, width - rest, 70 * 8);
  const small = L.mode === "portrait";
  return ui.place("hud", { anchor: "top-start", x: 12, y: 8 }, () => {
    const objective = (): void => {
      ui.column("objective", () => {
        ui.style(__l10nStyle(small ? "objective-small" : "objective")).paragraph(objText, objW - 30);
      }, { style: "hud-chip", width: objW });
    };
    const others = (): void => {
      if (turnW < naturalTurnW) {
        ui.column("turn", () => { ui.style(__l10nStyle("turn")).paragraph(turn, turnW - 18); }, { style: "hud-chip", width: turnW });
      } else ui.column("turn", () => { ui.style(__l10nStyle("turn")).label(turn); }, { style: "hud-chip" });
      dice(small);
      if (btn("II", "btn-pause", ["btn-icon"], { tooltip: t("hud.pause") })) pauseGame();
    };
    if (ownLine) {
      objective();
      ui.row("hud-row", others, { spacing: GAP, align: "center", width, justify: "end" });
    } else {
      ui.row("hud-row", () => { objective(); ui.spacer(); others(); }, { spacing: GAP, align: "center", width });
    }
    const s = app.session!;
    if (s.online && s.series) ui.style(__l10nStyle("tagline")).paragraph(matchLine(s.series), width);
    const clocks = s.clockNow();
    if (clocks || (small && (app.settings.showPips || s.state.cfg.options.cube))) {
      const summaries = Array.from({ length: s.state.cfg.players }, (_, seat) => {
        const pips = small && app.settings.showPips ? t("table.pips", { n: Rules.pipCount(s.state, seat) }) : "";
        const time = clocks ? t("table.left", { time: fmtClock(clocks.remaining[seat]!) }) : "";
        return pips || time ? [seatName(seat), pips, time].filter(Boolean).join(" ") : "";
      }).filter(Boolean);
      if (small && s.state.cfg.options.cube) summaries.push(cubeSummary(s.state));
      if (clocks && clocks.delay > 0 && !s.over) summaries.push(t("table.delayLeft", { n: Math.ceil(clocks.delay / 1000) }));
      ui.style(__l10nStyle("tagline")).paragraph(summaries.join(" · "), width);
    }
    if (s.online) {
      const deadline = s.online.view.deadline;
      const notice = !Online.link.connected ? t("online.reconnecting") : deadline
        ? t("online.deadline", { time: Online.formatOnlineTime(deadline) }) : "";
      if (notice) ui.style(__l10nStyle("tagline")).paragraph(notice, width);
    }
  }, { spacing: GAP, width });
}

function railLeft(_L: Layout, x: number, y: number, w: number, h: number, side: "start" | "end"): ui.Rect {
  const s = app.session!, st = s.state, def = s.def;
  const inner = w - 26;
  return ui.place("rail-left", { anchor: side === "start" ? "top-start" : "top-end", x, y }, () => {
    ui.style(__l10nStyle("rail-title")).label(t("rail.objective"));
    ui.style(__l10nStyle("rail-text")).paragraph(defBlurb(def) || defName(def), inner);
    const badges: [string, boolean][] = [[variantName(st.cfg.variant ?? st.cfg.ruleset), false], [t("badge.seats", { n: st.cfg.players }), false],
      [def.ranked ? t("badge.ranked") : t("badge.unranked"), !!def.ranked]];
    if ((def.options as { cube?: boolean } | undefined)?.cube) badges.push([t("badge.stakes", { n: st.cube.value }), false]);
    flow("badges", badges.map(([text, on], i) => ({
      label: text,
      build: () => { ui.id(`badge-${i}`).style(__l10nStyle("badge"), __l10nStyle(on && "badge-on")).label(text); },
    })), inner, { justify: "start" });
    if (st.cfg.options.cube && st.cube.owner >= 0) ui.style(__l10nStyle("pip")).paragraph(cubeSummary(st), inner);
    ui.style(__l10nStyle("rail-title")).label(t("rail.progress"));
    const me = s.online?.seat ?? 0;
    ui.style(__l10nStyle("pip")).paragraph(t("progress.line", { turn: st.turnNum, hits: st.stats.hits[me], off: st.off[me], total: Rules.markerCount(st.cfg) }), inner);
  }, { style: "rail", width: w, height: h, spacing: 6 });
}

function railRight(_L: Layout, x: number, y: number, w: number, h: number, side: "start" | "end"): ui.Rect {
  const s = app.session!, st = s.state;
  const inner = w - 26;
  return ui.place("rail-right", { anchor: side === "end" ? "top-end" : "top-start", x, y }, () => {
    ui.style(__l10nStyle("rail-title")).label(t("rail.table"));
    ui.style(__l10nStyle("rail-text")).paragraph(t(s.online ? "online.title" : "status.local"), inner);
    if (!s.online) ui.style(__l10nStyle("pip")).paragraph(t("status.seed", { seed: st.cfg.seed, v: Rules.RULES_VERSION }), inner);
    for (let p = 0; p < st.cfg.players; p++) {
      const active = p === st.active && !s.over;
      ui.column(`player-${p}`, () => {
        ui.row(`player-${p}-name`, () => {
          const color = seatColor(p);
          ui.id(`swatch-${p}`).widget("", {
            role: "none", size: { width: 15, height: 15 },
            draw: (r, ws) => {
              const k = ws.scale;
              draw.roundRect(r.x, r.y, r.width, r.height, r.width / 2, "rgba(255,255,255,0.55)");
              draw.roundRect(r.x + 2 * k, r.y + 2 * k, r.width - 4 * k, r.height - 4 * k, r.width / 2 - 2 * k, color);
            },
          });
          ui.label(seatName(p) + (st.alive[p] ? "" : t("player.out")), { weight: active ? "700" : "normal" });
        }, { spacing: 8, align: "center" });
        const counts = { off: st.off[p], rail: st.rail[p] };
        ui.style(__l10nStyle("pip")).label(app.settings.showPips
          ? t("player.stats", { ...counts, pips: Rules.pipCount(st, p) })
          : t("table.checkers", counts));
      }, { style: ["player-row", ...(active ? ["player-row-active"] : [])], width: inner, spacing: 2 });
    }
  }, { style: "rail", width: w, height: h, spacing: 6 });
}

function tray(L: Layout, anchor: ui.Anchor, x: number, y: number, maxW: number): ui.Rect {
  const legal = legalNow();
  const s = app.session!;
  const items: { label: string; id: string; on: boolean; fn: () => void; primary?: boolean }[] = [
    { label: t("btn.roll"), id: "btn-roll", on: legal.roll, fn: roll, primary: true },
    { label: t("btn.double"), id: "btn-double", on: legal.double, fn: offerStakes },
    { label: t("btn.pass"), id: "btn-pass", on: legal.pass, fn: pass },
    ...(s.online ? [] : [
      { label: t("btn.undo"), id: "btn-undo", on: legal.undo, fn: undoMove },
      { label: t("btn.hint"), id: "btn-hint", on: legal.hint, fn: hint },
    ]),
    { label: t("btn.skip"), id: "btn-skip", on: !s.over, fn: skipAnim },
  ];
  const inner = maxW - 18;
  const narrow = L.mode === "portrait";
  return ui.place("tray", { anchor, x, y }, () => {
    flow("tray-flow", items.map((it) => ({
      label: it.label,
      build: (w) => { if (btn(it.label, it.id, [it.primary && "btn-primary", L.mode === "short" && "btn-compact"], { disabled: !it.on }, w)) { it.fn(); ui.setFocus(null); } },
    })), inner, { fill: narrow });
  }, { style: "tray" });
}

function trayWidth(L: Layout, avail: number): number {
  if (L.mode === "portrait") return avail;
  const keys = ["btn.roll", "btn.double", "btn.pass", ...(app.session?.online ? [] : ["btn.undo", "btn.hint"]), "btn.skip"];
  const labels = keys.map((k) => t(k));
  const total = labels.reduce((a, l) => a + ui.measureText(l, { kind: "button", style: "btn" }).width / L.sc + 2, 0) + GAP * (labels.length - 1) + 18;
  return Math.min(avail, 736, total);
}

function tutorialCard(L: Layout, anchor: ui.Anchor, x: number, y: number, w: number): ui.Rect | null {
  const s = app.session!;
  const tut = s.tutorial;
  if (!tut || tut.done || s.over) return null;
  const step = s.def.tutorial!.steps[tut.step];
  if (!step) return null;
  const times = step.times ? ` (${Math.min(tut.count + 1, step.times)}/${step.times})` : "";
  const text = t(`ls.${s.def.id}.${tut.step}`, null, step.text) + times;
  const label = t("btn.finishLesson");
  const bw = ui.measureText(label, { kind: "button", style: "btn" }).width / L.sc + 2;
  const stacked = L.mode === "short" || w - bw - 40 < 180;
  const textW = stacked ? w - 30 : w - bw - 46;
  return ui.place("tutorial", { anchor, x, y }, () => {
    const body = (): void => {
      ui.paragraph(text, textW);
      if (btn(label, "btn-lesson-done")) later(finishLesson);
    };
    if (stacked) ui.column("tutorial-col", body, { spacing: 8, align: "stretch" });
    else ui.row("tutorial-row", body, { spacing: 12, align: "center" });
  }, { style: "tutorial", width: w });
}

function drawGame(L: Layout): void {
  const s = app.session!;
  const f = frame();
  const sc = L.sc, sa = f.safeArea;
  const lefty = app.settings.leftHanded;
  const top = hudTop(L);
  const topH = (top.y + top.height - sa.top) / sc + 8;
  app.hudBottom = topH;
  let trayRect: ui.Rect, tutRect: ui.Rect | null = null;
  const rails: ui.Rect[] = [];
  if (L.mode === "short") {
    // Landscape phone: only the Table rail (or the lesson card in its place), the tray beside it.
    const w = L.railW;
    const tut = tutorialCard(L, lefty ? "top-start" : "top-end", 12, topH, w);
    if (tut) rails.push(tut);
    else rails.push(railRight(L, 12, topH, w, Math.max(120, L.lh - topH - 8), lefty ? "start" : "end"));
    const tw = trayWidth(L, L.lw - w - 36);
    trayRect = tray(L, lefty ? "bottom-start" : "bottom-end", w + 24, 8, tw);
  } else {
    const avail = L.lw - 24;
    const tw = trayWidth(L, avail);
    trayRect = tray(L, lefty ? "bottom-start" : "bottom", lefty ? 12 : 0, 12, tw);
    const trayH = trayRect.height / sc + 12;
    tutRect = tutorialCard(L, "bottom", 0, trayH + 10, Math.min(544, L.lw * 0.92));
    if (L.mode !== "portrait") {
      const w = L.railW;
      const h = Math.max(120, (trayRect.y - sa.top) / sc - topH - 12);
      rails.push(railLeft(L, 12, topH, w, h, lefty ? "end" : "start"));
      rails.push(railRight(L, 12, topH, w, h, lefty ? "start" : "end"));
    }
  }
  // Dialogs over the table.
  if (cubeOpen()) {
    const st = s.state;
    card("cube", t("cube.title"), L, (inner) => {
      ui.paragraph(t("cube.text", { who: seatName(st.cube.pending.by), n: st.cube.pending.value }), inner);
      ui.row("cube-actions", () => {
        if (btn(t("btn.accept"), "btn-accept", ["btn-primary"])) answerCube(true);
        if (btn(t("btn.decline"), "btn-decline", ["btn-danger"])) answerCube(false);
      }, { spacing: 10, justify: "end", width: inner });
    }, pauseGame);
  }
  if (app.paused) {
    card("pause", t(s.online ? "btn.menu" : "pause.title"), L, (inner) => {
      const b = (label: string, id: string, cls: string[], fn: () => void): void => { if (btn(label, id, cls, {}, inner)) fn(); };
      b(t("btn.resume"), "btn-resume", ["btn-primary"], resumeGame);
      if (s.online) {
        if (s.online.view.clock || s.online.view.deadline) ui.paragraph(t("online.clockRunning"), inner);
        if (app.confirmConcede) {
          ui.paragraph(t("online.concedePrompt"), inner);
          b(t("online.concedeConfirm"), "btn-online-concede-confirm", ["btn-danger"], concedeOnline);
        } else b(t("online.concede"), "btn-online-concede", [], () => { app.confirmConcede = true; });
      } else b(t("btn.restart"), "btn-restart", [], () => later(restartTable));
      b(t("btn.settings"), "btn-pause-settings", [], () => openFromPause("settings"));
      b(t("btn.help"), "btn-pause-help", [], () => openFromPause("help"));
      b(t(s.online ? "online.back" : "btn.leave"), "btn-leave", ["btn-danger"], () => later(leaveTable));
    }, () => { if (frame().frame !== app.pausedAt) resumeGame(); });
  }
  closedCards([...(cubeOpen() ? ["cube"] : []), ...(app.paused ? ["pause"] : [])]);
  // Frame the board in what the HUD leaves (the browser build's safe rectangle).
  const W = f.width, H = f.height;
  let x0 = sa.left, x1 = W - sa.right, y0 = top.y + top.height + 6 * sc, y1 = Math.min(trayRect.y, tutRect ? tutRect.y : H) - 6 * sc;
  for (const r of rails) {
    if (r.x + r.width / 2 < W / 2) x0 = Math.max(x0, r.x + r.width + 6 * sc);
    else x1 = Math.min(x1, r.x - 6 * sc);
  }
  if (x1 - x0 < W * 0.45) { x0 = 0; x1 = W; }
  if (y1 - y0 < 40 * sc) { y0 = 0; y1 = H; }
  if (W <= 2 || H <= 2) return;
  render.frameBoard({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, W, H);
  if (app.paused || s.over || s.state.phase !== "move") return;
  const selectable = new Set<number | "rail" | "off">(legalOrigins());
  for (const move of app.selection?.moves ?? []) selectable.add(move.to);
  for (const spot of selectable) {
    const point = typeof spot === "number" ? render.pointPos(spot) : null;
    const pos = point ?? (spot === "off" ? render.offPos(s.state.cfg.players, s.state.active, 0) : { x: 0, z: 0 });
    const z = pos.z + (point ? (point.top ? 0.9 : -0.9) : 0);
    const rect = render.targetRect(pos.x, z, W, H, sc);
    const name = spot === "rail" ? t("sel.rail") : spot === "off" ? t("sel.bearOff") : t("place.point", { n: spot + 1 });
    if (rect) ui.target(name, rect, { role: "button" });
  }
}

// ------------------------------------------------------------------ full-window screens
/** A full-window screen (the browser's .bb-screen): the page scrolls, the
 * footer's buttons stay in view. */
const footH = new Map<string, number>();
function page(key: string, L: Layout, build: (inner: number) => void, footer?: (inner: number) => void): void {
  const inner = Math.min(960, L.lw - 32);
  const fh = footer ? (footH.get(key) ?? 60) : 0;
  ui.place(`page-${key}`, { anchor: "top-start", x: 0, y: 0 }, () => {
    ui.scrollArea(`${key}-scroll`, { width: L.lw, height: Math.max(80, L.lh - fh) }, () => {
      ui.row(`${key}-center`, () => {
        ui.column(`${key}-inner`, () => build(inner), { width: inner, spacing: 16, align: "stretch" });
      }, { width: L.lw - 2, justify: "center", padding: { top: 16, bottom: 16 } });
    });
    if (footer) {
      const r = ui.row(`${key}-foot`, () => {
        ui.column(`${key}-foot-inner`, () => footer(inner), { width: inner, align: "stretch" });
      }, { width: L.lw, justify: "center", padding: { top: 8, bottom: 12 } });
      footH.set(key, r.height / L.sc);
    }
  }, { style: "screen", width: L.lw, height: L.lh });
}
function section(id: string, inner: number, build: (w: number) => void): void {
  ui.column(id, () => build(inner - 38), { style: "section", width: inner, spacing: 8 });
}
function backRow(inner: number, label: string, fn: () => void, extra?: () => void): void {
  ui.row("back-row", () => { if (btn(label, "back", [])) fn(); extra?.(); }, { width: inner, spacing: 10, justify: "center" });
}

function drawPage(L: Layout): void {
  switch (app.phase) {
    case "title": return titleScreen(L);
    case "journey": return journeyScreen(L);
    case "learn": return learnScreen(L);
    case "challenges": return challengesScreen(L);
    case "setup": return setupScreen(L);
    case "results": return resultsScreen(L);
    case "settings": return settingsScreen(L);
    case "help": return helpScreen(L);
    case "history": return historyScreen(L);
    case "quizzes": return quizzesScreen(L);
    case "online": return onlineScreen(L);
    case "online-wait": return onlineWaitingScreen(L);
    default: break;
  }
}

function onlineScreen(L: Layout): void {
  if (ui.back()) { showTitle(); return; }
  page("online", L, (inner) => drawLobby(inner), (inner) => backRow(inner, t("btn.menu"), showTitle));
}

function onlineWaitingScreen(L: Layout): void {
  if (ui.back()) { openOnline(); return; }
  const view = Online.link.view;
  page("online-wait", L, (inner) => {
    ui.style(__l10nStyle("headline")).label(t("online.title"));
    if (view?.options.event === "scheduled") {
      ui.paragraph(t("online.startsAt", { time: Online.formatOnlineTime(view.options.startAt) }), inner);
    } else ui.paragraph(t(view ? "online.waitSeats" : "online.connecting"), inner);
  }, (inner) => backRow(inner, t("online.back"), openOnline));
}

function art(id: string, cls: string, w: number, h: number): void {
  ui.row(`${id}-row`, () => { ui.id(id).widget("", { role: "image", size: { width: w, height: h }, style: cls }); }, { justify: "center" });
}

function titleScreen(L: Layout): void {
  const snap = savedSnapshot();
  const m = masteryTitle();
  const progress = platform.getProgress();
  const today = Content.todayUTC();
  const dailyDef = Content.dailyForDate(today) as Def;
  const dailyDone = progress.daily.days.includes(today);
  const achCount = Object.keys(progress.achievements).length;
  const journeyDone = Object.keys(progress.journey).length;
  const now = new Date();
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const ms = next - now.getTime();
  if (ui.back()) { /* the title is the top screen */ }
  page("title", L, (inner) => {
    // The browser build shrank the key art to 18rem on short windows (max-height: 560px).
    const artW = Math.min(inner, L.lh < 600 ? 160 : L.lh < 760 ? 288 : 608);
    art("key-art", "art-key", artW, artW * 672 / 1200);
    ui.style(__l10nStyle("game-title"), __l10nStyle((L.lh < 600 || L.lw < 480) && { text: { size: L.lw < 360 ? 30 : 36 } })).label("Bearing Board");
    ui.style(__l10nStyle("tagline-center")).paragraph(t("title.tagline"), inner);
    ui.style(__l10nStyle("tagline-center")).paragraph(t("title.stats", { name: profileName(), title: m.title, stars: m.stars, a: achCount, total: Content.ACHIEVEMENTS.length }), inner);
    const items: { label: string; id: string; primary?: boolean; fn: () => void }[] = [];
    if (snap) items.push({ label: t("m.continue", { name: snap.def ? defName(snap.def) : snap.defId || t("m.savedTable") }), id: "m-continue", primary: true, fn: resumeSnapshot });
    items.push({ label: t("m.play"), id: "m-play", primary: true, fn: playNow });
    items.push({ label: `${t("m.daily")} ${t("daily.newIn", { h: Math.floor(ms / 3600000), m: Math.floor(ms / 60000) % 60 })}`, id: "m-daily", fn: startDaily });
    items.push({ label: t("m.journey", { done: journeyDone, total: Content.JOURNEY.length }), id: "m-journey", fn: () => go("journey") });
    items.push({ label: t("m.learn"), id: "m-learn", fn: () => go("learn") });
    items.push({ label: t("m.challenges"), id: "m-challenges", fn: () => go("challenges") });
    items.push({ label: t("m.practice"), id: "m-practice", fn: () => go("setup") });
    items.push({ label: t("online.title"), id: "m-online", fn: openOnline });
    items.push({ label: t("study.history"), id: "m-history", fn: () => go("history") });
    items.push({ label: t("study.quizzes"), id: "m-quizzes", fn: () => go("quizzes") });
    items.push({ label: t("m.settings"), id: "m-settings", fn: () => openFromTitle("settings") });
    items.push({ label: t("m.help"), id: "m-help", fn: () => openFromTitle("help") });
    if (platform.signedIn() && platform.inviteLink()) items.push({ label: t("starhermit.invite"), id: "m-invite", fn: copyInvite });
    if (!platform.signedIn()) items.push({ label: t("starhermit.signIn"), id: "m-sign-in", fn: () => { void requestSignIn().catch(() => undefined); } });
    // Two columns where the window is wide but short (the browser build's menu was one column of 24rem).
    const cols = L.lw >= 640 && L.lh < 760 ? 2 : 1;
    const menuW = Math.min(inner, cols === 2 ? 608 : 384);
    const bw = (menuW - GAP * (cols - 1)) / cols;
    ui.row("menu-center", () => {
      ui.grid("menu", () => {
        for (const it of items) if (btn(it.label, it.id, ["btn-menu", it.primary && "btn-primary"], {}, bw)) { it.fn(); }
      }, { columns: cols, gap: GAP, width: menuW });
    }, { justify: "center", width: inner });
    section("today", inner, (w) => {
      ui.row("today-head", () => {
        ui.style(__l10nStyle("section-title")).label(t("today.title"));
        if (dailyDone) ui.style(__l10nStyle("badge"), __l10nStyle("badge-on")).label(t("badge.finished"));
      }, { spacing: 8, align: "center" });
      ui.paragraph(defBlurb(dailyDef), w);
    });
  });
}

function tileGrid(id: string, inner: number, defs: { def: Def; badge?: string; stars?: number; chapter?: string }[], onPick: (def: Def) => void): void {
  const cols = Math.max(1, Math.floor((inner + GAP) / (216 + GAP)));
  const tw = (inner - GAP * (cols - 1)) / cols;
  ui.grid(id, () => {
    defs.forEach(({ def, badge, stars, chapter }, i) => {
      if (chapter) ui.cell({ span: cols, column: 0 }).style(__l10nStyle("chapter")).label(chapter);
      const name = defName(def);
      const clicked = ui.style(__l10nStyle("tile"), __l10nStyle({ width: tw })).id(`${id}-${i}`).button(name, {
        content: () => {
          ui.row(`${id}-${i}-head`, () => {
            ui.style(__l10nStyle("tile-name")).paragraph(name, tw - 28 - (badge ? 70 : 0));
            if (badge) ui.style(__l10nStyle("badge"), __l10nStyle("badge-on")).label(badge);
          }, { spacing: 6, align: "center" });
          ui.style(__l10nStyle("tile-sub")).paragraph(defBlurb(def), tw - 28);
          if (stars != null) ui.style(__l10nStyle("stars")).label(starsText(stars));
        },
      });
      if (clicked) onPick(def);
    });
  }, { columns: cols, gap: GAP, width: inner, align: "stretch" });
}

function journeyScreen(L: Layout): void {
  if (ui.back()) { showTitle(); return; }
  const progress = platform.getProgress();
  page("journey", L, (inner) => {
    ui.style(__l10nStyle("page-title")).label(t("journey.title"));
    ui.style(__l10nStyle("tagline")).paragraph(t("journey.desc"), inner);
    let last = -1;
    tileGrid("journey-grid", inner, (Content.JOURNEY as Def[]).map((def) => {
      const chapter = def.chapter !== last ? t(`chap.${def.chapter}`) : undefined;
      last = def.chapter ?? last;
      return { def, stars: progress.journey[def.id]?.stars || 0, chapter };
    }), (def) => startGame(def, { humanSeats: [0] }));
  }, (inner) => backRow(inner, t("btn.back"), showTitle));
}

function learnScreen(L: Layout): void {
  if (ui.back()) { showTitle(); return; }
  const progress = platform.getProgress();
  page("learn", L, (inner) => {
    ui.style(__l10nStyle("page-title")).label(t("learn.title"));
    ui.style(__l10nStyle("tagline")).paragraph(t("learn.desc"), inner);
    tileGrid("learn-grid", inner, (Content.LESSONS as Def[]).map((def) => ({ def, badge: progress.lessons[def.id]?.done ? t("badge.done") : undefined })), (def) => startGame(def, { humanSeats: [0] }));
  }, (inner) => backRow(inner, t("btn.back"), showTitle));
}

function challengesScreen(L: Layout): void {
  if (ui.back()) { showTitle(); return; }
  const progress = platform.getProgress();
  page("challenges", L, (inner) => {
    ui.style(__l10nStyle("page-title")).label(t("ch.title"));
    ui.style(__l10nStyle("tagline")).paragraph(t("ch.desc"), inner);
    tileGrid("challenge-grid", inner, (Content.CHALLENGES as Def[]).map((def) => ({ def, badge: progress.challenges[def.id]?.done ? t("badge.cleared") : undefined })), (def) => startGame(def, { humanSeats: [0] }));
  }, (inner) => backRow(inner, t("btn.back"), showTitle));
}

function field(id: string, label: string, w: number, control: () => void): void {
  ui.column(id, () => { ui.style(__l10nStyle("field-label")).label(label); control(); }, { spacing: 4, width: w, align: "stretch" });
}

function setupScreen(L: Layout): void {
  if (ui.back()) { showTitle(); return; }
  const f = app.setup;
  const choices = ["duel", "circuit", ...Object.keys(Rules.VARIANTS)];
  const clocks = Object.keys(Match.CLOCKS);
  const DIFFS = Object.values(AI.DIFFICULTIES) as { key: string; blurb: string }[];
  const start = (): void => {
    const choice = choices[f.ruleset]!;
    const variant = Rules.VARIANTS[choice as keyof typeof Rules.VARIANTS];
    const ruleset = variant?.ruleset ?? choice;
    const difficulty = DIFFS[f.difficulty]!.key;
    const players = choice === "circuit" ? f.players + 2 : 2;
    const humans = f.humans + 1;
    const seed = f.seed.trim() && /^\d+$/.test(f.seed.trim()) ? Number(f.seed.trim()) >>> 0 : null;
    const def = Content.practiceDef(difficulty, ruleset, seed, players, variant ? choice : null) as Def;
    if (humans > 1) def.hotseat = true;
    if (players === 2 && (f.target || f.speed)) def.table = { target: Match.MATCH_TARGETS[f.target]!, speed: clocks[f.speed]! };
    def.theme = (Content.THEMES[f.theme] ?? Content.THEMES[0]!).key;
    startGame(def, { humanSeats: [...Array(Math.min(humans, players)).keys()] });
  };
  page("setup", L, (inner) => {
    ui.style(__l10nStyle("page-title")).label(t("setup.title"));
    section("setup-form", inner, (w) => {
      ui.style(__l10nStyle("tagline")).paragraph(t("setup.desc"), w);
      field("f-ruleset", t("setup.ruleset"), w, () => { f.ruleset = ui.style(__l10nStyle({ maxWidth: w })).id("sel-ruleset").select(t("setup.ruleset"), f.ruleset, [t("setup.duel"), t("setup.circuit"), ...choices.slice(2).map(variantName)]); });
      field("f-difficulty", t("setup.difficulty"), w, () => { f.difficulty = ui.style(__l10nStyle({ maxWidth: w })).id("sel-difficulty").select(t("setup.difficulty"), f.difficulty, DIFFS.map((d) => `${aiLabel(d.key)} — ${t(`ai.${d.key}.b`, null, d.blurb)}`)); });
      if (f.ruleset === 1) field("f-players", t("setup.players"), w, () => { f.players = ui.id("sel-players").select(t("setup.players"), f.players, ["2", "3", "4"]); });
      field("f-humans", t("setup.humans"), w, () => { f.humans = ui.id("sel-humans").select(t("setup.humans"), f.humans, [t("setup.h1"), t("setup.h2")]); });
      field("f-theme", t("setup.theme"), w, () => { f.theme = ui.id("sel-theme").select(t("setup.theme"), f.theme, Content.THEMES.map((th: { key: string; label: string }) => themeLabel(th))); });
      field("f-seed", t("setup.seed"), w, () => {
        f.seed = ui.textField("f-seed-input", f.seed, { maxChars: 10, width: w, placeholder: t("setup.random") }).replace(/[^\d]/g, "");
        if (ui.submitted("f-seed-input")) start();
      });
      if (f.ruleset !== 1 || f.players === 0) {
        field("f-target", t("table.target"), w, () => { f.target = ui.id("sel-target").select(t("table.target"), f.target, Match.MATCH_TARGETS.map((n) => n ? t("table.points", { n }) : t("table.oneGame"))); });
        field("f-clock", t("table.clock"), w, () => {
          const names = clocks.map((key) => {
            const rule = Match.CLOCKS[key as keyof typeof Match.CLOCKS];
            const label = t(`table.clock.${key}`, null, rule.label);
            return rule.reserve ? t("table.clockOption", { label, time: fmtClock(rule.reserve), delay: rule.delay / 1000 }) : label;
          });
          f.speed = ui.style(__l10nStyle({ maxWidth: w })).id("sel-speed").select(t("table.clock"), f.speed, names);
        });
      }
    });
  }, (inner) => backRow(inner, t("btn.back"), showTitle, () => { if (btn(t("setup.start"), "f-start", ["btn-primary"])) start(); }));
}

function resultsScreen(L: Layout): void {
  const s = app.session;
  if (!s?.result) { showTitle(); return; }
  const { def, result: res, goalReport: rep, state } = s;
  const me = s.online?.seat ?? 0;
  const won = rep!.won;
  const markers = Rules.markerCount(state.cfg);
  const stars = def.kind === "journey" ? starsFor(def, rep!, state, s.thinkingMs) : 0;
  const next = nextContent();
  if (ui.back()) { if (s.online) openOnline(); else showTitle(); return; }
  page("results", L, (inner) => {
    const aw = Math.min(inner, L.lh < 760 ? 192 : 384);
    art("result-art", won ? "art-victory" : "art-road", aw, aw * 400 / 640);
    ui.style(__l10nStyle("headline")).label(t(won ? "res.victory" : "res.road"));
    if (s.series) {
      const text = s.series.winner === null ? matchLine(s.series) : t("table.matchWon", { who: seatName(s.series.winner), first: s.series.scores[0]!, second: s.series.scores[1]! });
      ui.style(__l10nStyle("tagline-center")).paragraph(text, inner);
    }
    const rating = s.online?.view.ratings?.[me];
    if (rating != null) ui.style(__l10nStyle("tagline-center")).paragraph(t("online.rating", { n: rating }), inner);
    const finish = { who: seatName(res.winner), reason: t(`reason.${res.reason}`, null, res.reason), turns: state.turnNum };
    const line = s.online ? t("online.finishedLine", finish) : t(res.winner === me ? "res.lineYou" : "res.line", {
      ...finish, name: defName(def), time: fmtClock(s.thinkingMs),
    });
    ui.style(__l10nStyle("tagline-center")).paragraph(line, inner);
    if (def.kind === "journey") ui.row("stars-row", () => { ui.style(__l10nStyle("stars-big")).label(starsText(stars), { tooltip: t("stars.aria", { n: stars }) }); }, { width: inner, justify: "center" });
    section("breakdown", inner, (w) => {
      ui.style(__l10nStyle("section-title")).label(t("res.breakdown"));
      ui.grid("breakdown-grid", () => {
        for (const b of res.breakdown) {
          ui.style(__l10nStyle("cell")).label(t(s.online && b.key === "total" ? "online.gamePoints" : `bd.${b.key}`, null, b.label));
          ui.style(__l10nStyle("cell")).label(String(b.value));
        }
      }, { columns: [{ fr: 1 }, { width: "auto", align: "end" }], gap: 0, width: w, rowStyle: "score-row" });
      ui.style(__l10nStyle("tagline")).paragraph(t("res.strikes", { mine: state.stats.hits[me], theirs: state.stats.hits.reduce((a: number, b: number, seat: number) => a + (seat === me ? 0 : b), 0), off: state.off[me], total: markers }), w);
    });
    if (rep!.items.length) {
      section("goals", inner, (w) => {
        ui.style(__l10nStyle("section-title")).label(t("res.goals"));
        ui.grid("goals-grid", () => {
          for (const g of rep!.items) {
            ui.style(__l10nStyle("cell")).paragraph(`${g.met ? "✓" : "✗"} ${t(`goal.${g.key}`, g.vars)}`, w - 120);
            ui.style(__l10nStyle("cell")).label(t(g.met ? "res.met" : "res.missed"));
          }
        }, { columns: [{ fr: 1 }, { width: "auto", align: "end" }], gap: 0, width: w, rowStyle: "score-row" });
      });
    }
    if (s.newAchievements.length) {
      section("achievements", inner, (w) => {
        ui.style(__l10nStyle("section-title")).label(t("res.achievements"));
        for (const a of s.newAchievements) {
          ui.row(`ach-${a.key}`, () => { ui.style(__l10nStyle("badge"), __l10nStyle("badge-on")).label(achLabel(a)); ui.paragraph(achDesc(a), w - 160); }, { spacing: 8, align: "center" });
        }
      });
    }
    if (!s.online || s.online.view.replay) section("mastery", inner, (w) => {
      ui.style(__l10nStyle("section-title")).label(t("res.mastery"));
      const m = masteryTitle();
      ui.paragraph(t("res.masteryLine", { title: m.title, stars: m.stars }), w);
      ui.style(__l10nStyle("tagline")).paragraph(t("res.versions", { seed: s.cfg.seed, r: Rules.RULES_VERSION, c: Content.CONTENT_VERSION }), w);
      if (btn(t("res.copyReplay"), "r-replay")) copyReplay();
      if (btn(t("study.review"), "r-study")) openReview();
    });
    const lb = s.lbPost ? (!s.lbResult ? t("starhermit.leaderboardPosting") : !s.lbResult.posted ? t("starhermit.leaderboardNotPosted") : s.lbResult.rank ? t("starhermit.leaderboardRank", { rank: s.lbResult.rank ?? 0 }) : t("starhermit.leaderboardPosted")) : null;
    if (lb) ui.style(__l10nStyle("tagline-center")).paragraph(lb, inner);
  }, (inner) => {
    ui.row("results-actions", () => {
      if (btn(t(s.online ? "online.back" : "btn.menu"), "r-menu")) { if (s.online) openOnline(); else showTitle(); }
      if (!s.online && (!s.series || s.series.winner !== null) && btn(t("btn.retry"), "r-retry")) retry();
      if (s.series && s.series.winner === null) {
        const waiting = s.online?.view.ready[me];
        const disabled = !!s.online && (!Online.link.connected || Online.link.pending || !!waiting);
        if (btn(t(waiting ? "online.waitTurn" : "table.nextGame"), "r-continue", ["btn-primary"], { disabled })) continueMatch();
      }
      if (next && btn(t(def.kind === "journey" ? "btn.nextStage" : "btn.nextLesson"), "r-next", ["btn-primary"])) startGame(next, { humanSeats: [0] });
    }, { width: inner, spacing: 10, justify: "center" });
  });
}

function reviewAction(action: { type: string; from?: number | "rail"; to?: number | "off"; die?: number }): string {
  if (action.type === "move") {
    const from = action.from === "rail" ? t("place.rail") : t("place.point", { n: Number(action.from) + 1 });
    const to = action.to === "off" ? t("place.off") : t("place.point", { n: Number(action.to) + 1 });
    return t("hint.move", { from, to, die: action.die ?? 0 });
  }
  const labels: Record<string, string> = { roll: "btn.roll", double: "btn.double", accept: "btn.accept", decline: "btn.decline" };
  return t(labels[action.type] ?? `study.action.${action.type}`, null, action.type);
}

function reviewScreen(L: Layout): void {
  const study = app.study!;
  const nav = app.review;
  if (ui.back()) { closeReview(); return; }
  const entries = nav.onlyBlunders ? study.reviewRows.filter((row) => row.blunder) : study.reviewRows;
  if (nav.focusIndex !== null) {
    const index = entries.findIndex((row) => row.index === nav.focusIndex);
    if (index >= 0) { nav.index = index; nav.focusIndex = null; }
  }
  nav.index = Math.min(nav.index, Math.max(0, entries.length - 1));
  const row = entries[nav.index];
  const current = row ? (nav.after ? row.after : row.before) : study.state;
  if (nav.painted !== current) {
    nav.painted = current;
    render.sync(current, []);
    render.settle();
    const move = row?.chosen;
    if (row && move?.type === "move" && move.from != null && move.to != null) {
      const origin = move.from === "rail" ? { x: 0, z: 0 } : render.pointPos(move.from);
      const target = move.to === "off" ? render.offPos(current.cfg.players, row.seat, row.before.off[row.seat]) : render.pointPos(move.to);
      render.setSelection(origin, [target]);
    } else render.clearSelection();
  }
  const f = frame();
  const width = Math.min(L.lw - 24, 690);
  const top = ui.place("study-summary", { anchor: "top", x: 0, y: 8 }, () => {
    ui.style(__l10nStyle("section-title")).heading(t("study.review"));
    if (row) {
      ui.paragraph(t("study.turn", { turn: row.turn, who: seatName(row.seat), index: nav.index + 1, total: entries.length }), width);
      ui.paragraph(t("study.played", { move: reviewAction(row.chosen) }), width);
      if (row.chosen.type !== "move") ui.paragraph(cubeSummary(current), width);
      if (row.loss > 0.001) ui.paragraph(t("study.better", { move: reviewAction(row.better), loss: row.loss.toFixed(2) }), width);
      if (row.blunder) ui.style(__l10nStyle("badge")).label(t("study.blunder"));
    } else ui.paragraph(t(study.reviewStats ? "study.empty" : "study.analyzing"), width);
    if (study.reviewStats) {
      const stats = study.reviewStats[0]!;
      if (stats.performance != null) ui.paragraph(t("study.performanceSeat", { who: seatName(0), n: stats.performance, blunders: stats.blunders }), width);
    }
  }, { width, spacing: 5 });
  const bottom = ui.place("study-actions", { anchor: "bottom", x: 0, y: 12 }, () => {
    const filter = ui.id("study-blunders").checkbox(t("study.onlyBlunders"), nav.onlyBlunders);
    if (filter !== nav.onlyBlunders) { nav.onlyBlunders = filter; nav.index = 0; nav.after = false; }
    ui.row("study-nav", () => {
      if (btn(t("btn.back"), "study-back")) closeReview();
      if (btn("‹", "study-prev", [], { disabled: nav.index === 0, tooltip: t("study.previous") })) { nav.index--; nav.after = false; }
      if (btn(nav.after ? t("study.before") : t("study.after"), "study-flip", [], { disabled: !row })) nav.after = !nav.after;
      if (btn("›", "study-next", [], { disabled: nav.index + 1 >= entries.length, tooltip: t("study.next") })) { nav.index++; nav.after = false; }
    }, { width, spacing: 8, justify: "center" });
  }, { width, spacing: 5, align: "center" });
  const left = f.safeArea.left, right = f.width - f.safeArea.right;
  const y = top.y + top.height + 6 * L.sc;
  const h = Math.max(24 * L.sc, bottom.y - y - 6 * L.sc);
  render.frameBoard({ x: left, y, w: right - left, h }, f.width, f.height);
}

function historyScreen(L: Layout): void {
  if (ui.back()) { showTitle(); return; }
  const games = recentReviews();
  const history = platform.getProgress().reviews;
  const records = Object.values(history);
  const totals = records.reduce((all, game) => {
    const stats = game.seats[0];
    if (!stats) return all;
    all.rolls += stats.rolls;
    all.doubles += stats.doubles;
    all.luck += stats.diceLuck;
    if (stats.performance != null) { all.accuracy += stats.performance * stats.decisions; all.decisions += stats.decisions; }
    return all;
  }, { rolls: 0, doubles: 0, luck: 0, accuracy: 0, decisions: 0 });
  page("history", L, (inner) => {
    ui.style(__l10nStyle("page-title")).label(t("study.history"));
    ui.paragraph(t("study.record", { games: records.length, wins: records.filter((game) => game.winner === 0).length }), inner);
    ui.paragraph(t("study.dice", { rolls: totals.rolls, doubles: totals.doubles, luck: totals.luck.toFixed(1) }), inner);
    if (totals.decisions) ui.paragraph(t("study.average", { n: Math.round(totals.accuracy / totals.decisions) }), inner);
    const blunders = games.flatMap((game) => (game.blunders ?? []).map((entry) => ({ game, ...entry })));
    if (blunders.length) section("blunder-log", inner, (w) => {
      ui.style(__l10nStyle("section-title")).heading(t("study.blunderLog"));
      for (const entry of blunders.slice(0, 30)) {
        const label = t("study.blunderPick", { name: defName(entry.game.def), turn: entry.turn, loss: entry.loss.toFixed(2) });
        if (btn(label, `blunder-${entry.game.id}-${entry.index}`, [], {}, w)) openReview(entry.game, entry.index);
      }
    });
    for (const game of games) {
      const record = history[game.id];
      section(`study-game-${game.id}`, inner, (w) => {
        if (btn(t("study.game", { name: defName(game.def), date: new Date(game.startedAt).toISOString().slice(0, 10) }), `study-open-${game.id}`, [], {}, w)) openReview(game);
        if (record) ui.paragraph(t("study.result", { who: record.winner === 0 ? t("seat.you") : t("seat.rival", { n: record.winner }), points: record.points }), w);
      });
    }
  }, (inner) => backRow(inner, t("btn.back"), showTitle));
}

function quizzesScreen(L: Layout): void {
  if (ui.back()) { showTitle(); return; }
  page("quizzes", L, (inner) => {
    ui.style(__l10nStyle("page-title")).label(t("study.quizzes"));
    const complete = platform.getProgress().quizzes;
    for (const quiz of Tactics.QUIZZES) {
      const title = t(`quiz.${quiz.id}.title`);
      if (btn(complete[quiz.id] ? `✓ ${title}` : title, `q-${quiz.id}`, [], {}, inner)) openQuiz(quiz);
    }
  }, (inner) => backRow(inner, t("btn.back"), showTitle));
}

function quizScreen(L: Layout): void {
  const quiz = app.quiz!;
  if (ui.back()) { go("quizzes"); return; }
  const { choice, answer } = quiz;
  const correct = answer !== null && choice.answers.includes(answer);
  const width = Math.min(570, L.lw - 24);
  const top = ui.place("quiz-title", { anchor: "top", x: 0, y: 8 }, () => {
    ui.style(__l10nStyle("section-title")).heading(t(`quiz.${choice.id}.title`));
    ui.paragraph(t(`quiz.${choice.id}.prompt`), width);
    if (choice.roll) diceForQuiz(choice.roll, width);
  }, { width, spacing: 6 });
  const bottom = ui.place("quiz-options", { anchor: "bottom", x: 0, y: 8 }, () => {
    if (answer !== null) ui.paragraph(t(`quiz.${choice.id}.${correct ? "correct" : "retry"}`), width);
    choice.choices.forEach((cmd, i) => {
      if (btn(reviewAction(cmd), `quiz-choice-${i}`, correct && i === answer ? ["btn-primary"] : [], { disabled: correct }, width)) answerQuiz(i);
    });
    if (btn(t("btn.back"), "quiz-back")) go("quizzes");
  }, { width, spacing: 6 });
  const f = frame();
  const y = top.y + top.height + 6 * L.sc;
  render.frameBoard({ x: f.safeArea.left, y, w: f.width - f.safeArea.left - f.safeArea.right, h: Math.max(24 * L.sc, bottom.y - y - 6 * L.sc) }, f.width, f.height);
}

function diceForQuiz(roll: number[], width: number): void {
  ui.style(__l10nStyle("turn")).paragraph(roll.map((value) => t("die.aria", { n: value })).join(" · "), width);
}

function keysText(): string {
  const key = (a: string): string => {
    const l = bindingLabel(a);
    const names: Record<string, string> = { Escape: "Esc", ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Space: t("key.Space") };
    return names[l] ?? l.replace(/^Key/, "").replace(/^Digit/, "");
  };
  return [
    `${t("key.roll")} ${key("roll")}`, `${t("key.undo")} ${key("undo")}`, `${t("key.hint")} ${key("hint")}`,
    `${t("key.pause")} ${key("pause")}`, `${t("key.camera")} ${key("camera")}`,
    `${t("key.navigate")} ${key("prev")} ${key("next")}`, `${t("key.confirm")} ${key("confirm")}`,
  ].join(" · ");
}

function settingsScreen(L: Layout): void {
  if (ui.back()) { closeSubscreen(); return; }
  const st = app.settings;
  page("settings", L, (inner) => {
    ui.style(__l10nStyle("page-title")).label(t("set.title"));
    section("set-table", inner, (w) => {
      field("s-theme", t("set.theme"), w, () => {
        const i = Math.max(0, Content.THEMES.findIndex((th: { key: string }) => th.key === st.theme));
        const n = ui.id("sel-theme-setting").select(t("set.theme"), i, Content.THEMES.map((th: { key: string; label: string }) => themeLabel(th)));
        if (n !== i) setSetting("theme", Content.THEMES[n]!.key);
      });
      // Sound, graphics, language, controls and accessibility are the runtime's Options.
      if (btn(t("btn.options"), "s-options", [], {}, w)) __l10nOptions();
    });
    section("set-access", inner, (w) => {
      ui.style(__l10nStyle("section-title")).label(t("set.access"));
      for (const [key, label] of [["leftHanded", "set.lh"], ["haptics", "set.hap"], ["toggleSelect", "set.ts"], ["showPips", "set.pips"]] as const) {
        const v = ui.id(`s-${key}`).checkbox(t(label), st[key]);
        if (v !== st[key]) setSetting(key, v);
      }
      field("s-ta", t("set.ta"), w, () => {
        const opts = [1, 1.5, 2];
        const i = Math.max(0, opts.indexOf(st.timingAssist));
        const n = ui.id("sel-ta").select(t("set.ta"), i, opts.map((m) => `${m}×`));
        if (n !== i) setSetting("timingAssist", opts[n]!);
      });
      ui.style(__l10nStyle("sub-title")).label(t("set.keys"));
      ui.paragraph(keysText(), w);
      ui.style(__l10nStyle("sub-title")).label(t("set.profile"));
      field("s-name", t("set.name"), w, () => {
        const shown = st.profileName || t("profile.default");
        const v = ui.textField("s-name-input", shown, { maxChars: 24, width: w });
        if (v !== shown) {
          const clean = v.trim();
          setSetting("profileName", !clean || clean === t("profile.default") ? "" : v.slice(0, 24));
        }
      });
      ui.style(__l10nStyle("sub-title")).label(t("set.data"));
      ui.row("s-data", () => {
        if (btn(t("set.replayTut"), "s-tutorial-reset")) resetTutorials();
        if (btn(t("set.wipe"), "s-wipe", ["btn-danger"])) wipeProgress();
      }, { spacing: 10 });
    });
  }, (inner) => ui.row("s-done-row", () => { if (btn(t("btn.done"), "s-back", ["btn-primary"])) closeSubscreen(); }, { width: inner, justify: "center" }));
}

function helpScreen(L: Layout): void {
  if (ui.back()) { closeSubscreen(); return; }
  const theme = Content.themeByKey(app.settings.theme);
  page("help", L, (inner) => {
    ui.style(__l10nStyle("page-title")).label(t("help.title"));
    for (const k of ["road", "dice", "strikes", "bearoff", "cube", "scoring", "controls", "colors"]) {
      section(`h-${k}`, inner, (w) => {
        ui.style(__l10nStyle("section-title")).label(t(`h.${k}.t`));
        if (k === "colors") {
          flow("legend", theme.players.slice(0, 4).map((c: number, i: number) => {
            const text = i === 0 ? t("help.you") : t("help.rival", { n: i });
            return {
              label: text,
              build: () => {
                ui.row(`legend-${i}`, () => {
                  ui.id(`legend-sw-${i}`).widget("", { role: "none", size: { width: 14, height: 14 }, draw: (r) => { draw.roundRect(r.x, r.y, r.width, r.height, r.width / 2, `#${c.toString(16).padStart(6, "0")}`); } });
                  ui.label(text);
                }, { style: "badge", spacing: 6, align: "center" });
              },
            };
          }), w, { justify: "start" });
        }
        ui.paragraph(plain(t(`h.${k}.html`)), w);
        if (k === "controls") ui.style(__l10nStyle("tagline")).paragraph(keysText(), w);
      });
    }
  }, (inner) => ui.row("h-done-row", () => { if (btn(t("btn.done"), "h-back", ["btn-primary"])) closeSubscreen(); }, { width: inner, justify: "center" }));
}


export function drawScreens(): void {
  if (app.phase !== "help") { drawScreensImmediate(); return; }
  const actions = ["roll","undo","hint","pause","camera","prev","next","confirm","cancel"];
  const version = JSON.stringify([(app as any).settings ?? (app as any).options ?? {}, (platform as any).options ?? {}, actions.map((action) => bindings(action))]);
  ui.retain!("help-screen", version, drawScreensImmediate);
}

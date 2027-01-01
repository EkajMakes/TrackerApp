/**
 * views.js — PURE presentation derivations. No DOM, no IndexedDB, no clock.
 *
 * The rule for stage 3 is that a ui/ module computes nothing: it turns a view
 * model into elements and wires taps to actions. Everything a screen needs to
 * *know* is derived here, on top of the engine, so no aggregation, rounding,
 * date arithmetic or config lookup ever leaks into a renderer.
 *
 * Nothing in this file decides economy rules — it reads them from scoring.js
 * and config.js and arranges the answers for display.
 */

import { addDays, appDateOf, daysBetween, weekKeyOf, weekdayOf, parseDate } from './time.js';
import { formatClock, scheduleView as buildScheduleView } from './schedule.js';
import { dailyTargetOf, dayFlagOf, isRostered, labelOf, taskList } from './config.js';
import { pickNow, transitionView } from './now.js';
import {
  activeCustomTasks,
  anchoredOn,
  availableSkips,
  award,
  awardFor,
  bonusHeadroom,
  completionsOfTaskInWeek,
  completionsOfTaskOnDay,
  currentStep,
  customDone,
  graceRemaining,
  groupedFailures,
  isLive,
  nextTierFor,
  pendingSummary,
  records,
  tierFor,
  undoBlockedReason,
  undosRemaining,
} from './scoring.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAY_LABEL = {
  mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday',
  fri: 'Friday', sat: 'Saturday', sun: 'Sunday',
};

/** "2026-09-07" → "Sep 7". Label formatting only; the math lives in time.js. */
export function shortDate(appDate) {
  const { month, day } = parseDate(appDate);
  return `${MONTHS[month - 1]} ${day}`;
}

/** A duration in ms → "2d 4h" / "6h 12m" / "8m". */
export function humanDuration(ms) {
  const minutes = Math.max(0, Math.ceil(ms / 60000));
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}

/* ------------------------------------------------------------------ *
 * Header — pinned to every screen                                     *
 * ------------------------------------------------------------------ */

export function headerView(world, nowMs, cfg, schedule = null) {
  const pending = pendingSummary(world, nowMs, cfg);
  const streak = world.state.currentStreak;
  const tier = tierFor(streak, cfg);
  const next = nextTierFor(streak, cfg);
  const best = records(world, cfg);

  // What the ladder line says. Below the top rung it counts down to the next
  // name; on the open-ended rung it reports the day number and tomorrow's
  // multiplier, because there is no next name to reach.
  let progress;
  if (next) {
    const daysAway = next.at - streak;
    progress = {
      kind: 'next-tier',
      daysAway,
      nextName: next.name,
      text: `${daysAway} more day${daysAway === 1 ? '' : 's'} to ${next.name}`,
    };
  } else if (tier.beyond && tier.atCap) {
    progress = { kind: 'capped', text: `Day ${tier.daysIntoTier + 1} · ${tier.multiplier.toFixed(2)}x · maxed` };
  } else if (tier.beyond) {
    progress = {
      kind: 'climbing',
      text: `Day ${tier.daysIntoTier + 1} · ${tier.multiplier.toFixed(2)}x · +${tier.perDay.toFixed(2)} tomorrow`,
    };
  } else {
    progress = { kind: 'top', text: `${tier.multiplier.toFixed(2)}x` };
  }

  return {
    // `balance` keeps its name in the data; the UI calls it Points, because
    // nothing is spent any more.
    balance: world.state.balance,
    negative: world.state.balance < 0,
    streak,
    greeting: cfg.greeting ?? null,
    // The tier CURRENTLY being applied — never the one being worked toward.
    tierName: tier.name,
    tierColor: tier.color ?? null,
    fx: tier.fx,
    multiplier: tier.multiplier,
    beyond: tier.beyond,
    atCap: tier.atCap,
    progress,
    nextTier: next && { name: next.name, multiplier: next.multiplier, daysAway: next.at - streak },
    // Stated plainly, never scolding: the fact and the record it fell short of.
    recordStreak: best.longestStreak.days,
    isRecordNow: best.isRecordNow,
    behindRecordBy: best.behindRecordBy,
    skipsAvailable: availableSkips(world).length,
    graceRemaining: graceRemaining(world, weekKeyOf(appDateOf(nowMs, cfg), cfg), cfg),
    graceNotice: graceNotice(world, nowMs, cfg),
    transition: transitionView(schedule, nowMs, cfg),
    pending,
  };
}

/**
 * "Yesterday was a miss. Your 14-day streak is intact…" — shown on the day
 * after a grace day, until that day has an anchor of its own.
 */
function graceNotice(world, nowMs, cfg) {
  const today = appDateOf(nowMs, cfg);
  const grace = (world.graceDays ?? []).find((g) => g.appDate === addDays(today, -1));
  if (!grace || anchoredOn(world, today, cfg)) return null;
  const weekStart = WEEKDAY_LABEL[weekdayOf(weekKeyOf(today, cfg))];
  const back = grace.weekKey === weekKeyOf(today, cfg)
    ? `back ${weekStart}`
    : 'and a new week has given you another';
  return `Yesterday was a miss. Your ${grace.streakHeld}-day streak is intact — grace day used, ${back}.`;
}

/* ------------------------------------------------------------------ *
 * Now                                                                 *
 * ------------------------------------------------------------------ */

/** 272000 → "4:32", 3850000 → "1:04:10". */
export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const pad = (n) => String(n).padStart(2, '0');
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(total % 60)}` : `${m}:${pad(total % 60)}`;
}

/** The running clock, derived from the stored start every time it is asked. */
export function timerView(startedAt, nowMs) {
  const elapsed = nowMs - startedAt;
  return { elapsed: formatElapsed(elapsed), canStop: elapsed >= 5 * 60000 };
}

/** The one card. */
export function nowView(world, nowMs, cfg, schedule = null) {
  const pick = pickNow(world, schedule, nowMs, cfg);
  const { kind, block } = pick;
  const task = pick.task && taskRow(world, pick.task, nowMs, cfg);
  const kicker = {
    running: 'In progress',
    active: 'Right now',
    open: 'Still open today',
    // "3:00", not "3:00pm": the next block is never twelve hours away.
    next: block && `Next up at ${formatClock(block.startMin).replace(/[ap]m$/, '')}`,
    done: 'Done for today',
  }[kind];
  return {
    kind,
    kicker,
    task,
    title: task?.label ?? 'Everything is done',
    blockLabel: block && block.label !== task?.label ? block.label : null,
    timeRange: block?.timeRange ?? null,
    remainingLabel: block?.remainingLabel ?? null,
    color: block?.color ?? null,
    startedAt: pick.startedAt ?? null,
    timer: pick.startedAt ? timerView(pick.startedAt, nowMs) : null,
  };
}

/* ------------------------------------------------------------------ *
 * Today                                                               *
 * ------------------------------------------------------------------ */

/** Everything a screen needs to draw one task and act on it. */
function taskRow(world, task, nowMs, cfg) {
  const appDate = appDateOf(nowMs, cfg);
  const weekKey = weekKeyOf(appDate, cfg);
  const weekday = weekdayOf(appDate);
  const tier = tierFor(world.state.currentStreak, cfg);
  const todays = completionsOfTaskOnDay(world, task.id, appDate);
  const doneToday = todays.length;

  let progress = null;
  if (task.type === 'quota' || task.type === 'target') {
    progress = { done: completionsOfTaskInWeek(world, task.id, weekKey).length, target: task.target, scope: 'week' };
  } else if (task.type === 'daily') {
    progress = { done: doneToday, target: dailyTargetOf(task), scope: 'day' };
  } else if (task.type === 'sequence') {
    progress = { done: doneToday, target: task.steps.length, scope: 'steps' };
  } else if (task.type === 'bonus') {
    progress = { done: doneToday, target: task.dailyCap, scope: 'cap' };
  }

  const met = progress ? progress.done >= progress.target : false;
  const sequence = task.type === 'sequence' ? currentStep(world, task, appDate) : null;
  const studyAgain = task.type === 'quota' && doneToday === 1 && task.doubleDayBonus
    ? `Study again today for +${task.doubleDayBonus}`
    : null;
  const next = awardFor(world, task, appDate, weekKey, cfg);

  // Nothing more is wanted from this task today, so its row moves out of the way.
  const settled = task.type === 'custom' ? customDone(world, task.id)
    : task.type === 'quota' ? (doneToday > 0 && !studyAgain)
      : ['daily', 'sequence', 'bonus'].includes(task.type) ? met
        : false;
  const latest = todays.at(-1);

  return {
    id: task.id,
    label: labelOf(task, weekday),
    type: task.type,
    anchor: task.anchor,
    points: task.points,
    note: task.note ?? null,
    // What this tap is worth right now, at the tier in force today. A bonus
    // settles tonight, so its figure is the full award before the weekly cap.
    awardNow: next.points ?? award(task.points, tier),
    targetBonus: task.targetBonus ?? null,
    flag: dayFlagOf(task, weekday),
    progress,
    met,
    settled,
    studyAgain,
    overTarget: next.gateReason === 'over-target',
    capReached: next.gateReason === 'daily-cap' || (task.type === 'bonus' && met),
    locked: task.type === 'bonus' && cfg.bonusRequiresAnchor && !anchoredOn(world, appDate, cfg),
    // Only the current step is ever exposed; what comes after is not a choice.
    step: sequence && {
      id: sequence.id,
      label: sequence.label,
      minutes: sequence.minutes ?? null,
      number: task.steps.indexOf(sequence) + 1,
      count: task.steps.length,
    },
    needsValue: task.unit != null || sequence?.capture === 'number',
    unit: sequence?.unit ?? task.unit ?? null,
    pool: task.pool ?? null,
    // A bonus at its cap, a finished sequence and a finished to-do are refused
    // by the engine; everything else can always be recorded again.
    disabled: met && ['bonus', 'sequence'].includes(task.type) || (task.type === 'custom' && settled),
    // The most recent live completion is the one an undo would take back;
    // the control only appears while that is actually possible.
    undoable: latest && !undoBlockedReason(world, latest, nowMs, cfg)
      ? { id: latest.id, pointsAwarded: latest.pointsAwarded, label: labelOf(task, weekday) }
      : null,
  };
}

const asTask = (row) => ({ ...row, type: 'custom', anchor: false });

export function todayView(world, nowMs, cfg) {
  const appDate = appDateOf(nowMs, cfg);
  const weekKey = weekKeyOf(appDate, cfg);
  const weekday = weekdayOf(appDate);
  const anchored = anchoredOn(world, appDate, cfg);
  const locked = cfg.bonusRequiresAnchor && !anchored;
  const undosLeft = undosRemaining(world, nowMs, cfg);

  const tasks = taskList(cfg)
    .filter((task) => isRostered(task, weekday))
    .map((task) => taskRow(world, task, nowMs, cfg));
  // Still active, or finished today (so a misclick can be undone from here).
  const custom = (world.customTasks ?? [])
    .filter((t) => !customDone(world, t.id) || completionsOfTaskOnDay(world, t.id, appDate).length)
    .map((t) => taskRow(world, asTask(t), nowMs, cfg));

  return {
    appDate,
    dateLabel: shortDate(appDate),
    weekdayLabel: WEEKDAY_LABEL[weekday],
    anchored,
    locked,
    tasks,
    custom,
    pending: pendingSummary(world, nowMs, cfg),
    bonusHeadroom: bonusHeadroom(world, weekKey, cfg),
    bonusWeeklyCap: cfg.bonusWeeklyCap,
    undosRemaining: undosLeft,
    undosPerDay: cfg.undosPerDay ?? 0,
  };
}

/* ------------------------------------------------------------------ *
 * Open Tabs — things left undone, not verdicts                        *
 * ------------------------------------------------------------------ */

export const OPEN_TABS_SHOWN = 3;

export function openTabsView(world, cfg) {
  const groups = groupedFailures(world); // already highest refund first
  return {
    shown: groups.slice(0, OPEN_TABS_SHOWN),
    more: groups.slice(OPEN_TABS_SHOWN),
    skipsAvailable: availableSkips(world).length,
    skipsPerWeek: cfg.skipsPerWeek,
    refreshDay: WEEKDAY_LABEL[cfg.weekStart.slice(0, 3).toLowerCase()],
  };
}

/* ------------------------------------------------------------------ *
 * History                                                             *
 * ------------------------------------------------------------------ */

/** Every balance-moving event, oldest first, accumulated into a series. */
function balanceSeries(world) {
  const events = [];
  for (const c of world.completions) {
    if (c.pointsAwarded) events.push({ t: c.settledAt ?? c.timestamp, delta: c.pointsAwarded });
    // An undo took its points back out at the moment it was voided.
    if (c.voidedAt && c.voidedRefund) events.push({ t: c.voidedAt, delta: -c.voidedRefund });
  }
  for (const f of world.failures) {
    events.push({ t: f.createdAt, delta: -f.actualDeduction });
    if (f.resolvedVia === 'skip') events.push({ t: f.resolvedAt, delta: f.actualDeduction });
  }

  events.sort((a, b) => a.t - b.t);
  let running = 0;
  return events.map((e) => {
    running += e.delta;
    return { t: e.t, balance: running };
  });
}

function seriesBounds(values) {
  if (!values.length) return { min: 0, max: 0, range: 1 };
  const min = Math.min(...values);
  const max = Math.max(...values);
  return { min, max, range: max - min || 1 };
}

export function historyView(world, nowMs, cfg, meta = null) {
  const currentWeek = weekKeyOf(appDateOf(nowMs, cfg), cfg);

  // --- completions by week -------------------------------------------------
  const byWeek = new Map();
  const weekOf = (key) => {
    if (!byWeek.has(key)) {
      byWeek.set(key, {
        weekKey: key,
        label: shortDate(key),
        isCurrent: key === currentWeek,
        earned: 0,
        penalised: 0,
        refunded: 0,
        tasks: new Map(),
      });
    }
    return byWeek.get(key);
  };

  for (const c of world.completions) {
    if (!isLive(c)) continue; // undone taps are history, not counts
    const week = weekOf(c.weekKey);
    week.earned += c.pointsAwarded ?? 0;
    const row = week.tasks.get(c.taskId)
      ?? { taskId: c.taskId, label: c.label ?? c.taskId, count: 0, points: 0, pending: 0 };
    row.count += 1;
    row.points += c.pointsAwarded ?? 0;
    // An unsettled bonus is not a zero — it has not been scored yet.
    if (c.pointsAwarded === null) row.pending += 1;
    week.tasks.set(c.taskId, row);
  }
  for (const f of world.failures) {
    const week = weekOf(f.incurredWeekKey);
    week.penalised += f.actualDeduction;
    if (f.resolvedVia === 'skip') week.refunded += f.actualDeduction;
  }

  const weeks = [...byWeek.values()]
    .map((w) => ({
      ...w,
      tasks: [...w.tasks.values()].sort((a, b) => b.points - a.points || a.label.localeCompare(b.label)),
      net: w.earned - w.penalised + w.refunded,
    }))
    .sort((a, b) => b.weekKey.localeCompare(a.weekKey));

  // --- weight: the recorded VALUE only, never a scoring signal -------------
  const weightEntries = world.completions
    .filter((c) => isLive(c) && c.value !== null && c.value !== undefined)
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((c) => ({ appDate: c.appDate, label: shortDate(c.appDate), value: c.value, unit: c.unit }));
  const weight = {
    entries: weightEntries,
    unit: weightEntries.at(-1)?.unit ?? null,
    latest: weightEntries.at(-1)?.value ?? null,
    ...seriesBounds(weightEntries.map((e) => e.value)),
  };

  // --- running balance -----------------------------------------------------
  const series = balanceSeries(world);
  const balance = {
    points: series,
    current: world.state.balance, // the state row stays authoritative
    // The one place this total is ever stated.
    owed: groupedFailures(world).reduce((sum, g) => sum + g.totalActual, 0),
    ...seriesBounds(series.map((p) => p.balance)),
  };

  const resolvedFailures = world.failures
    .filter((f) => f.resolvedAt !== null)
    .sort((a, b) => b.resolvedAt - a.resolvedAt)
    .map((f) => ({ ...f, dateLabel: shortDate(f.incurredAppDate) }));

  // What a wipe would destroy, in the terms the confirmation speaks in.
  const liveOnly = world.completions.filter(isLive);
  const resetsUsed = meta?.resetsUsed ?? 0;
  const reset = {
    resetsUsed,
    unlimited: cfg.resetsAllowed === null,
    resetsRemaining: Math.max(0, (cfg.resetsAllowed ?? Infinity) - resetsUsed),
    lastResetLabel: meta?.lastResetAt ? shortDate(appDateOf(meta.lastResetAt, cfg)) : null,
    completions: world.completions.length,
    live: liveOnly.length,
    failures: world.failures.length,
    archived: (world.archive ?? []).length,
    balance: world.state.balance,
    streak: world.state.currentStreak,
    since: liveOnly.reduce((first, c) => (!first || c.appDate < first ? c.appDate : first), null),
    through: liveOnly.reduce((last, c) => (!last || c.appDate > last ? c.appDate : last), null),
  };

  return { weeks, weight, balance, resolvedFailures, reset, records: recordsView(world, cfg) };
}

/**
 * Records — the ratchet that replaced spending.
 *
 * Every figure is derived from the ledger on read; nothing is stored, so a
 * voided completion or a restored backup can never leave a record stranded
 * above what actually happened.
 */
export function recordsView(world, cfg) {
  const r = records(world, cfg);
  return {
    longestStreak: {
      ...r.longestStreak,
      startLabel: r.longestStreak.start ? shortDate(r.longestStreak.start) : null,
      endLabel: r.longestStreak.end ? shortDate(r.longestStreak.end) : null,
    },
    longestTopTierRun: r.longestTopTierRun,
    bestWeek: r.bestWeek && { ...r.bestWeek, label: shortDate(r.bestWeek.weekKey) },
    current: r.current,
    behindRecordBy: r.behindRecordBy,
    isRecordNow: r.isRecordNow,
  };
}

/* ------------------------------------------------------------------ *
 * Info — the daily quote and the to-do editor                         *
 * ------------------------------------------------------------------ */

/**
 * The quote for an app-day. Counting days since a fixed date means the same
 * quote all day, a different one tomorrow, and the whole list before a repeat.
 * `peek` is the "another" control: it steps ahead for now and changes nothing
 * about tomorrow.
 */
export function quoteFor(quotes, appDate, peek = 0) {
  if (!quotes?.length) return null;
  return quotes[(daysBetween('1970-01-01', appDate) + peek) % quotes.length];
}

export function infoView(world, nowMs, cfg, { quotes = null, quotePeek = null } = {}) {
  const appDate = appDateOf(nowMs, cfg);
  const earned = new Map(world.completions.filter(isLive).map((c) => [c.taskId, c]));
  return {
    appDate,
    quote: quoteFor(quotes, appDate, quotePeek?.appDate === appDate ? quotePeek.steps : 0),
    active: activeCustomTasks(world),
    // What each one actually paid, read off its completion and not its row.
    done: (world.customTasks ?? [])
      .filter((t) => earned.has(t.id))
      .map((t) => ({ ...t, completion: earned.get(t.id) }))
      .sort((a, b) => b.completion.timestamp - a.completion.timestamp)
      .map(({ completion, ...t }) => ({
        ...t, awarded: completion.pointsAwarded, dateLabel: shortDate(completion.appDate),
      })),
    limits: cfg.customTasks,
  };
}

/* ------------------------------------------------------------------ *
 * The whole screen, in one object                                     *
 * ------------------------------------------------------------------ */

export function buildView(world, nowMs, cfg, extras = {}) {
  const today = todayView(world, nowMs, cfg);
  const nowCard = nowView(world, nowMs, cfg, extras.schedule);
  // What Switch offers: everything still open today, whatever the clock says.
  nowCard.others = [...today.tasks, ...today.custom].filter((t) => !t.settled && t.id !== nowCard.task?.id);
  return {
    now: nowMs,
    header: headerView(world, nowMs, cfg, extras.schedule),
    nowCard,
    today,
    // The schedule is config-shaped data rather than ledger state, so it is
    // passed in rather than derived from the world.
    schedule: extras.schedule
      ? buildScheduleView(extras.schedule, nowMs, cfg, extras.scheduleOffset ?? 0)
      : null,
    openTabs: openTabsView(world, cfg),
    info: infoView(world, nowMs, cfg, extras),
    history: historyView(world, nowMs, cfg, extras.meta ?? null),
  };
}

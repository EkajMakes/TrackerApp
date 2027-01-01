/**
 * scoring.js — THE ENGINE. Pure: no DOM, no IndexedDB, no Date.now().
 *
 * Everything operates on a plain "world" object and an explicit instant, both
 * passed in as arguments, and returns a new world. rollover.js (stage 2) maps
 * IndexedDB stores onto this shape; the tests drive it directly.
 *
 *   world = {
 *     state:        { lastProcessedTimestamp, lastSettledAppDate, balance,
 *                     currentStreak, currentWeekKey, activeTimer },
 *     completions:  [...],   // append-only event ledger, source of truth
 *     failures:     [...],   // never deleted; resolved with resolvedAt/Via
 *     skips:        [...],   // never deleted; lapsed with lapsedAt
 *     missedTargets:[...],   // display only — not failures, not redeemable
 *     archive:      [...],   // rows rescued from cut features; never written at runtime
 *     customTasks:  [...],   // user-written to-dos; done-ness is derived from completions
 *     graceDays:    [...],   // days whose miss was forgiven, one row each
 *   }
 *
 * Invariants this file must never trade away (see CLAUDE.md):
 *  - records are never removed from a collection, only resolved in place;
 *  - points are scored once at the settling event, never recomputed later;
 *  - the multiplier applies to earned points only, never to penalties or
 *    refunds, and always at the tier settled at the app-day's start.
 */

import {
  addDays,
  appDateOf,
  boundariesBetween,
  isWeekBoundaryClose,
  weekKeyAfter,
  weekKeyOf,
  weekdayOf,
} from './time.js';
import { dailyTargetOf, isRostered, tasksOfType } from './config.js';

/* ------------------------------------------------------------------ *
 * World construction and small immutable helpers                      *
 * ------------------------------------------------------------------ */

export function createWorld(nowMs, cfg) {
  const appDate = appDateOf(nowMs, cfg);
  const weekKey = weekKeyOf(appDate, cfg);
  const world = {
    state: {
      lastProcessedTimestamp: nowMs,
      // Nothing before install is settled; the first close is today's.
      lastSettledAppDate: addDays(appDate, -1),
      balance: 0,
      currentStreak: 0,
      currentWeekKey: weekKey,
      installedAt: nowMs,
      // { taskId, startedAt } while a Start timer runs. Not a record.
      activeTimer: null,
    },
    completions: [],
    failures: [],
    skips: [],
    missedTargets: [],
    // Rows rescued from features that have been cut. Nothing writes here at
    // runtime; the stage-6 migration fills it and the export carries it.
    archive: [],
    customTasks: [],
    graceDays: [],
  };
  return grantWeeklySkips(world, weekKey, nowMs, cfg);
}

const clone = (world) => ({
  state: { ...world.state },
  completions: world.completions.slice(),
  failures: world.failures.slice(),
  skips: world.skips.slice(),
  missedTargets: world.missedTargets.slice(),
  archive: (world.archive ?? []).slice(),
  customTasks: (world.customTasks ?? []).slice(),
  graceDays: (world.graceDays ?? []).slice(),
});

/** Replace one record in a collection by id, leaving the rest untouched. */
function replaceById(list, id, patch) {
  return list.map((row) => (row.id === id ? { ...row, ...patch } : row));
}

/* ------------------------------------------------------------------ *
 * Ledger queries — every count is derived, nothing is denormalised    *
 * ------------------------------------------------------------------ */

/**
 * A voided completion — undone as a misclick — counts for NOTHING: not quota,
 * not dailyTarget, not bonus headroom, not anchor status, not the streak. It
 * stays in the ledger and in the export regardless; undo marks, never deletes.
 * Every count below goes through this filter, which is why there is no way to
 * forget it in one place and not another.
 */
export const isLive = (c) => !c.voidedAt;

export const liveCompletions = (world) => world.completions.filter(isLive);

export const completionsOnDay = (world, appDate) =>
  world.completions.filter((c) => isLive(c) && c.appDate === appDate);

export const completionsOfTaskOnDay = (world, taskId, appDate) =>
  world.completions.filter((c) => isLive(c) && c.taskId === taskId && c.appDate === appDate);

/**
 * A completion past its `dailyCap` is recorded but does not count: otherwise
 * six taps on one Monday would meet a 6/week quota and dodge five failures.
 */
export const completionsOfTaskInWeek = (world, taskId, weekKey) =>
  world.completions.filter((c) =>
    isLive(c) && c.taskId === taskId && c.weekKey === weekKey && c.gateReason !== 'daily-cap');

export const openFailures = (world) => world.failures.filter((f) => f.resolvedAt === null);

export const availableSkips = (world) =>
  world.skips.filter((s) => s.spentAt === null && s.lapsedAt === null);

/** Stamped at completion, so retiring a task never rewrites a past streak. */
const isAnchor = (c, cfg) => c.anchor ?? cfg.tasks[c.taskId]?.anchor === true;

/** Did any anchor task get completed on this app-day? */
export function anchoredOn(world, appDate, cfg) {
  return completionsOnDay(world, appDate).some((c) => isAnchor(c, cfg));
}

/** The first step of a sequence not yet done on this app-day, or null. */
export function currentStep(world, task, appDate) {
  const done = new Set(completionsOfTaskOnDay(world, task.id, appDate).map((c) => c.stepId));
  return task.steps.find((s) => !done.has(s.id)) ?? null;
}

export function graceRemaining(world, weekKey, cfg) {
  const used = (world.graceDays ?? []).filter((g) => g.weekKey === weekKey).length;
  return Math.max(0, cfg.graceDaysPerWeek - used);
}

/** Bonus points already banked in a week — drives the weekly cap headroom. */
export function bonusPointsAwardedInWeek(world, weekKey) {
  return world.completions
    .filter((c) => isLive(c) && c.weekKey === weekKey && c.taskType === 'bonus')
    .reduce((sum, c) => sum + (c.pointsAwarded ?? 0), 0);
}

export function bonusHeadroom(world, weekKey, cfg) {
  return Math.max(0, cfg.bonusWeeklyCap - bonusPointsAwardedInWeek(world, weekKey));
}

/* ------------------------------------------------------------------ *
 * Multiplier                                                          *
 * ------------------------------------------------------------------ */

/**
 * The tier in force at a given streak.
 *
 * The named rungs come straight from config. Above the LAST rung the ladder
 * keeps climbing: `beyondTopTier.perDay` per extra day, hard-stopped at `max`.
 * At streak N above threshold T:
 *
 *     multiplier = min(max, topMultiplier + (N - T) * perDay)
 *
 * so with the shipped numbers day 7 is 1.50x, day 20 is 1.76x, and day 57
 * reaches 2.50x and stays there however long the run gets.
 *
 * Returns the tier plus what it takes to read the ladder: whether this is the
 * open-ended rung, how many days into it, and whether the cap is reached.
 */
export function tierFor(streak, cfg) {
  const tiers = cfg.streak.tiers;
  let index = 0;
  for (let i = 0; i < tiers.length; i += 1) if (streak >= tiers[i].at) index = i;

  const tier = tiers[index];
  const isTop = index === tiers.length - 1;
  const beyond = cfg.streak.beyondTopTier;

  if (!isTop || !beyond) {
    return {
      ...tier,
      multiplier: tier.multiplier,
      beyond: false,
      daysIntoTier: streak - tier.at,
      atCap: false,
      nextDayMultiplier: null,
    };
  }

  const raw = tier.multiplier + (streak - tier.at) * beyond.perDay;
  const multiplier = Math.min(beyond.max, round2(raw));
  const next = Math.min(beyond.max, round2(tier.multiplier + (streak + 1 - tier.at) * beyond.perDay));
  return {
    ...tier,
    multiplier,
    beyond: true,
    daysIntoTier: streak - tier.at,
    atCap: multiplier >= beyond.max,
    // What tomorrow pays, so the UI can say "+0.02 tomorrow" without doing math.
    nextDayMultiplier: next,
    perDay: beyond.perDay,
    max: beyond.max,
  };
}

/** Two decimals, free of binary-float dust: 1.5 + 13*0.02 must be 1.76, not 1.7600000000000002. */
function round2(n) {
  return Math.round(n * 100) / 100;
}

/** The next named rung above a streak, or null at the top of the ladder. */
export function nextTierFor(streak, cfg) {
  return cfg.streak.tiers.find((t) => t.at > streak) ?? null;
}

/** Earned points only. Never applied to penalties or refunds. */
export function award(points, tier) {
  return Math.round(points * tier.multiplier);
}

/* ------------------------------------------------------------------ *
 * Balance                                                             *
 * ------------------------------------------------------------------ */

function credit(world, amount) {
  world.state.balance += amount;
  return world;
}

/* ------------------------------------------------------------------ *
 * Completing a task (tap time)                                        *
 * ------------------------------------------------------------------ */

/**
 * What the next completion of a task pays. The one place award rules live: the
 * tap and the figure on the tile both come from here, so they cannot disagree.
 */
export function awardFor(world, task, appDate, weekKey, cfg) {
  const tier = tierFor(world.state.currentStreak, cfg);
  const doneToday = completionsOfTaskOnDay(world, task.id, appDate).length;

  // Deferred to day close, when anchor status and weekly headroom are final.
  if (task.type === 'bonus') return { points: null, gateReason: null };
  if (task.type === 'sequence') {
    return { points: award(Math.round(task.points / task.steps.length), tier), gateReason: null };
  }
  if (task.type === 'quota') {
    if (task.dailyCap && doneToday >= task.dailyCap) return { points: 0, gateReason: 'daily-cap' };
    const past = completionsOfTaskInWeek(world, task.id, weekKey).length >= task.target;
    if (past && !task.extraEarnsPoints) return { points: 0, gateReason: 'over-target' };
    const bonus = doneToday === 1 ? task.doubleDayBonus ?? 0 : 0;
    return { points: award(task.points + bonus, tier), gateReason: null };
  }
  if (task.type === 'daily' && doneToday >= dailyTargetOf(task) && !task.extraEarnsPoints) {
    return { points: 0, gateReason: 'over-target' };
  }
  // target, tracker and custom to-dos: the completion itself is what earns.
  return { points: award(task.points, tier), gateReason: null };
}

/**
 * Record a completion. Callers must run rollover(world, now, cfg) first, so
 * that a tap after a day boundary lands in the new app-day with the closing
 * day already settled.
 *
 * Returns { ok, world, completion?, milestones?, reason? }. Rejections are
 * complete no-ops and return the SAME world object.
 */
export function completeTask(world, { taskId, timestamp, value = null, poolLabel = null, stepId = null }, cfg) {
  const task = cfg.tasks[taskId] ?? customTask(world, taskId);
  if (!task) return { ok: false, reason: 'unknown-task', world };

  const appDate = appDateOf(timestamp, cfg);
  const weekKey = weekKeyOf(appDate, cfg);
  const tier = tierFor(world.state.currentStreak, cfg);

  // dailyCap is the one bonus limit knowable at tap time: it caps the number
  // of completions, not their points, so it needs no future knowledge.
  if (task.type === 'bonus' && completionsOfTaskOnDay(world, taskId, appDate).length >= task.dailyCap) {
    return { ok: false, reason: 'daily-cap', world };
  }
  if (task.type === 'custom' && customDone(world, taskId)) return { ok: false, reason: 'already-done', world };

  let step = null;
  if (task.type === 'sequence') {
    step = currentStep(world, task, appDate);
    if (!step) return { ok: false, reason: 'already-done', world };
    // Naming the step makes a double-tap harmless: the second one is stale.
    if (stepId && stepId !== step.id) return { ok: false, reason: 'not-the-current-step', world };
    if (step.capture === 'number' && !Number.isFinite(value)) return { ok: false, reason: 'needs-a-number', world };
  }

  const { points, gateReason } = awardFor(world, task, appDate, weekKey, cfg);
  const completion = {
    id: 'cmp:' + taskId + ':' + new Date(timestamp).toISOString(),
    taskId,
    taskType: task.type,
    label: task.label,
    anchor: task.anchor === true,
    timestamp,
    appDate,
    weekKey,
    pointsAwarded: points,
    multiplierApplied: points ? tier.multiplier : null,
    settledAt: points === null ? null : timestamp,
    gateReason,
    value,
    unit: step?.unit ?? task.unit ?? null,
    poolLabel,
    stepId: step?.id ?? null,
    voidedAt: null,
    voidedRefund: null,
  };

  const next = clone(world);
  next.completions = [...next.completions, completion];
  if (points) credit(next, points);
  // A sequence keeps its timer until the last step; everything else is done.
  if (next.state.activeTimer?.taskId === taskId && !(step && currentStep(next, task, appDate))) {
    next.state.activeTimer = null;
  }
  return { ok: true, world: next, completion, milestones: milestonesOf(world, next, completion, cfg) };
}

/* ------------------------------------------------------------------ *
 * The Start timer                                                     *
 * ------------------------------------------------------------------ */

/** Stores WHEN it started, never a count, so reload and app close cost nothing. */
export function startTimer(world, taskId, nowMs, cfg) {
  if (!cfg.tasks[taskId] && !customTask(world, taskId)) return { ok: false, reason: 'unknown-task', world };
  const next = clone(world);
  next.state.activeTimer = { taskId, startedAt: nowMs };
  return { ok: true, world: next };
}

/** Stopping is free: no record, no penalty, no trace. */
export function stopTimer(world) {
  const next = clone(world);
  next.state.activeTimer = null;
  return { ok: true, world: next };
}

/* ------------------------------------------------------------------ *
 * Custom to-dos                                                       *
 * ------------------------------------------------------------------ */

/** A to-do in the shape of a task, so completing one is not a special case. */
export function customTask(world, id) {
  const row = (world.customTasks ?? []).find((t) => t.id === id);
  return row && { id, type: 'custom', label: row.label, points: row.points, anchor: false };
}

/** Derived, so an undo reopens a to-do without touching its row. */
export const customDone = (world, id) => world.completions.some((c) => isLive(c) && c.taskId === id);

export const activeCustomTasks = (world) =>
  (world.customTasks ?? []).filter((t) => !customDone(world, t.id));

/** Add a to-do, or edit the one named by `id`. */
export function saveCustomTask(world, { id = null, label, points, note = '' }, nowMs, cfg) {
  const { minPoints, maxPoints, maxActive } = cfg.customTasks;
  const name = String(label ?? '').trim();
  if (!name) return { ok: false, reason: 'needs-a-label', world };
  if (!Number.isInteger(points) || points < minPoints || points > maxPoints) {
    return { ok: false, reason: 'points-out-of-range', world };
  }
  const fields = { label: name, points, note: String(note ?? '').trim() || null };

  const next = clone(world);
  if (id) {
    if (!next.customTasks.some((t) => t.id === id)) return { ok: false, reason: 'not-found', world };
    next.customTasks = replaceById(next.customTasks, id, { ...fields, editedAt: nowMs });
  } else {
    if (activeCustomTasks(world).length >= maxActive) return { ok: false, reason: 'max-active', world };
    next.customTasks.push({
      id: 'custom:' + new Date(nowMs).toISOString(), ...fields, createdAt: nowMs, editedAt: null,
    });
  }
  return { ok: true, world: next };
}

/* ------------------------------------------------------------------ *
 * Undo — a misclick correction, deliberately small                    *
 * ------------------------------------------------------------------ */

/**
 * How many undos are left today.
 *
 * Derived from the ledger like everything else: undo is same-app-day only, so
 * the voided completions bearing today's appDate ARE today's undos. There is
 * no counter to drift, and the allowance resets at the day boundary for free
 * because tomorrow's appDate matches nothing voided today.
 */
export function undosUsedOn(world, appDate) {
  return world.completions.filter((c) => c.voidedAt && c.appDate === appDate).length;
}

export function undosRemaining(world, nowMs, cfg) {
  return Math.max(0, (cfg.undosPerDay ?? 0) - undosUsedOn(world, appDateOf(nowMs, cfg)));
}

/** Why a completion cannot be undone right now, or null if it can. */
export function undoBlockedReason(world, completion, nowMs, cfg) {
  if (!completion) return 'not-found';
  if (completion.voidedAt) return 'already-voided';

  const today = appDateOf(nowMs, cfg);
  // Same app-day only. Once the boundary has settled the day, the completion
  // has already fed penalties, the streak and bonus settlement — reopening it
  // would mean rescoring a closed day, which nothing in this app ever does.
  if (completion.appDate !== today) return 'day-closed';
  if (world.state.lastSettledAppDate && completion.appDate <= world.state.lastSettledAppDate) {
    return 'day-closed';
  }
  if (undosRemaining(world, nowMs, cfg) <= 0) return 'no-undos-left';
  return null;
}

/**
 * Undo a completion tapped by mistake.
 *
 * Writes `voidedAt` — never deletes — and takes back exactly what was awarded,
 * read off the record rather than recomputed from config, so a mid-week retune
 * cannot make an undo refund a different number than the tap paid. An unsettled
 * bonus (`pointsAwarded === null`) banked nothing, so it returns nothing; its
 * points simply flow back into the day's headroom by no longer counting.
 *
 * Rejections are complete no-ops and return the SAME world object.
 */
export function undoCompletion(world, completionId, nowMs, cfg) {
  const completion = world.completions.find((c) => c.id === completionId);
  const blocked = undoBlockedReason(world, completion, nowMs, cfg);
  if (blocked) return { ok: false, reason: blocked, world };

  const refund = completion.pointsAwarded ?? 0;
  if (refund < 0) {
    throw new Error(`refusing to undo ${completionId}: pointsAwarded is negative (${refund})`);
  }

  const next = clone(world);
  next.completions = replaceById(next.completions, completion.id, {
    voidedAt: nowMs,
    voidedRefund: refund,
  });
  next.state.balance -= refund;

  // Undo can only ever return the balance to where it stood before the tap —
  // never above it, whatever the tier is doing now.
  if (next.state.balance > world.state.balance) {
    throw new Error('undo raised the balance; refusing to persist a scoring error');
  }
  return { ok: true, world: next, refunded: refund, completion: next.completions.find((c) => c.id === completion.id) };
}

/* ------------------------------------------------------------------ *
 * Failures                                                            *
 * ------------------------------------------------------------------ */

/**
 * Write one Failure. Ids are deterministic — daily keys on the app-day, quota
 * keys on the week, because a quota shortfall belongs to a week rather than to
 * whichever Sunday closed it. A replay that re-derives the same id is a no-op
 * rather than a duplicate, and never deducts twice.
 */
function writeFailure(world, { task, kind, incurredAppDate, incurredWeekKey, at, penalty = task.penalty }) {
  const scope = kind === 'quota' ? incurredWeekKey : incurredAppDate;
  const prefix = 'fail:' + task.id + ':' + scope + ':';
  const n = world.failures.filter((f) => f.id.startsWith(prefix)).length;
  const id = prefix + n;
  if (world.failures.some((f) => f.id === id)) return world;

  world.state.balance -= penalty;
  world.failures = [
    ...world.failures,
    {
      id,
      taskId: task.id,
      label: task.label,
      kind,
      incurredAppDate,
      incurredWeekKey,
      // Live from now until the boundary that ends the FOLLOWING week.
      redeemThroughWeekKey: weekKeyAfter(incurredWeekKey),
      penalty,
      // What a skip refunds. Rows from before stage 7 can be lower than their
      // penalty, because the old floor absorbed part of the hit.
      actualDeduction: penalty,
      createdAt: at,
      resolvedAt: null,
      resolvedVia: null,
      resolvedBySkipId: null,
    },
  ];
  return world;
}

/* ------------------------------------------------------------------ *
 * Skips                                                               *
 * ------------------------------------------------------------------ */

function grantWeeklySkips(world, weekKey, at, cfg) {
  const next = clone(world);
  for (let n = 0; n < cfg.skipsPerWeek; n += 1) {
    const id = 'skip:grant:' + weekKey + ':' + n;
    if (next.skips.some((s) => s.id === id)) continue;
    next.skips = [
      ...next.skips,
      {
        id,
        source: 'weekly-grant',
        grantedWeekKey: weekKey,
        grantedAt: at,
        spentAt: null,
        spentOnFailureId: null,
        lapsedAt: null,
      },
    ];
  }
  return next;
}

/**
 * Spend one skip against an open Failure.
 *
 * Guarded: any failure with a non-null resolvedAt is rejected, which covers
 * both an entry already cleared by a skip and one that expired at a week
 * boundary. An expired entry is permanently unredeemable. The guard runs
 * before a skip is consumed and before any balance change, so a rejection is
 * a complete no-op and returns the SAME world object.
 */
export function spendSkip(world, failureId, nowMs) {
  const failure = world.failures.find((f) => f.id === failureId);
  if (!failure) return { ok: false, reason: 'not-found', world };
  if (failure.resolvedAt !== null) {
    return { ok: false, reason: failure.resolvedVia === 'expired' ? 'expired' : 'already-resolved', world };
  }
  // Weekly grants lapse at the week boundary; purchases never do, so spend
  // the perishable one first.
  const skip =
    availableSkips(world).find((s) => s.source === 'weekly-grant') ?? availableSkips(world)[0];
  if (!skip) return { ok: false, reason: 'no-skips', world };

  const next = clone(world);
  next.failures = replaceById(next.failures, failure.id, {
    resolvedAt: nowMs,
    resolvedVia: 'skip',
    resolvedBySkipId: skip.id,
  });
  next.skips = replaceById(next.skips, skip.id, {
    spentAt: nowMs,
    spentOnFailureId: failure.id,
  });
  // Refund exactly what the miss cost, read off the row.
  credit(next, failure.actualDeduction);
  return { ok: true, world: next, refunded: failure.actualDeduction, skipId: skip.id };
}

/* ------------------------------------------------------------------ *
 * Settlement                                                          *
 * ------------------------------------------------------------------ */

/**
 * Settle one app-day close. Ordering matters and is not negotiable:
 *
 *   1. bonus completions for the closing day (before the streak moves, so
 *      they use the tier settled at that day's start);
 *   2. daily misses for the closing day, tagged forward to the next week;
 *   3. at a week boundary: expire the PREVIOUS cycle's failures, then write
 *      this week's quota shortfalls tagged forward, then target bonuses,
 *      then skips;
 *   4. the streak, last.
 *
 * Writing shortfalls before expiring would erase them in the same pass — and
 * a Sunday daily miss with them, since the last day boundary of a week IS the
 * week boundary.
 */
export function settleDayClose(world, closingAppDate, boundaryInstant, cfg) {
  // A day is never settled twice, even if a caller replays boundaries.
  if (world.state.lastSettledAppDate && closingAppDate <= world.state.lastSettledAppDate) {
    return world;
  }

  const next = clone(world);
  const D = closingAppDate;
  const weekday = weekdayOf(D);
  const weekKey = weekKeyOf(D, cfg);
  const tier = tierFor(next.state.currentStreak, cfg); // settled at D's START
  const anchored = anchoredOn(next, D, cfg);

  // --- 1. bonus settlement -------------------------------------------------
  let headroom = bonusHeadroom(next, weekKey, cfg);
  const unsettled = completionsOnDay(next, D)
    .filter((c) => c.taskType === 'bonus' && c.pointsAwarded === null)
    .sort((a, b) => a.timestamp - b.timestamp);

  for (const c of unsettled) {
    const task = cfg.tasks[c.taskId];
    let pts = 0;
    let gateReason = null;
    if (!task) {
      gateReason = 'task-retired'; // tapped, then cut from config before the day closed
    } else if (cfg.bonusRequiresAnchor && !anchored) {
      gateReason = 'anchor-missing';
    } else {
      const full = award(task.points, tier);
      pts = Math.max(0, Math.min(full, headroom));
      headroom -= pts;
      if (pts < full) gateReason = 'weekly-cap';
    }
    next.completions = replaceById(next.completions, c.id, {
      pointsAwarded: pts,
      multiplierApplied: pts ? tier.multiplier : null,
      settledAt: boundaryInstant,
      gateReason,
    });
    if (pts) credit(next, pts);
  }

  // --- 2. daily misses for the closing day ---------------------------------
  for (const task of tasksOfType(cfg, 'daily')) {
    if (!isRostered(task, weekday)) continue;
    const short = Math.max(0, dailyTargetOf(task) - completionsOfTaskOnDay(next, task.id, D).length);
    for (let n = 0; n < short; n += 1) {
      writeFailure(
        next,
        { task, kind: 'daily', incurredAppDate: D, incurredWeekKey: weekKey, at: boundaryInstant },
      );
    }
  }
  // A part-done sequence keeps what it earned and fails only what is left.
  for (const task of tasksOfType(cfg, 'sequence')) {
    if (!isRostered(task, weekday)) continue;
    const done = new Set(completionsOfTaskOnDay(next, task.id, D).map((c) => c.stepId));
    const missing = task.steps.filter((s) => !done.has(s.id)).length;
    if (!missing) continue;
    writeFailure(next, {
      task,
      kind: 'sequence',
      incurredAppDate: D,
      incurredWeekKey: weekKey,
      at: boundaryInstant,
      penalty: Math.round((task.penalty * missing) / task.steps.length),
    });
  }

  // --- 3. week close -------------------------------------------------------
  if (isWeekBoundaryClose(D, cfg)) {
    // a. expire the previous cycle — resolve in place, never delete.
    next.failures = next.failures.map((f) =>
      f.resolvedAt === null && f.redeemThroughWeekKey === weekKey
        ? { ...f, resolvedAt: boundaryInstant, resolvedVia: 'expired' }
        : f,
    );

    // c. quota shortfalls for the week that just closed.
    for (const task of tasksOfType(cfg, 'quota')) {
      const short = Math.max(0, task.target - completionsOfTaskInWeek(next, task.id, weekKey).length);
      for (let n = 0; n < short; n += 1) {
        writeFailure(
          next,
          { task, kind: 'quota', incurredAppDate: D, incurredWeekKey: weekKey, at: boundaryInstant },
        );
      }
    }

    // d. target bonuses — once, at the tier settled at D's start.
    for (const task of tasksOfType(cfg, 'target')) {
      const met = completionsOfTaskInWeek(next, task.id, weekKey).length >= task.target;
      const id = (met ? 'tb:' : 'miss:') + task.id + ':' + weekKey;
      if (met) {
        if (next.completions.some((c) => c.id === id)) continue;
        const pts = award(task.targetBonus, tier);
        next.completions = [
          ...next.completions,
          {
            id,
            taskId: task.id,
            taskType: 'target-bonus',
            label: task.label + ' — target bonus',
            timestamp: boundaryInstant,
            appDate: D,
            weekKey,
            pointsAwarded: pts,
            multiplierApplied: tier.multiplier,
            settledAt: boundaryInstant,
            gateReason: null,
            value: null,
            unit: null,
            poolLabel: null,
            voidedAt: null,
            voidedRefund: null,
          },
        ];
        credit(next, pts);
      } else if (!next.missedTargets.some((m) => m.id === id)) {
        // Display only: a missed target is not a failure and not redeemable.
        next.missedTargets = [
          ...next.missedTargets,
          {
            id,
            taskId: task.id,
            label: task.label,
            weekKey,
            target: task.target,
            reached: completionsOfTaskInWeek(next, task.id, weekKey).length,
            forfeited: task.targetBonus,
            at: boundaryInstant,
          },
        ];
      }
    }

    // e. skips: weekly grants lapse, purchases are untouched.
    next.skips = next.skips.map((s) =>
      s.source === 'weekly-grant' &&
      s.grantedWeekKey === weekKey &&
      s.spentAt === null &&
      s.lapsedAt === null
        ? { ...s, lapsedAt: boundaryInstant }
        : s,
    );
    const granted = grantWeeklySkips(next, weekKeyAfter(weekKey), boundaryInstant, cfg);
    next.skips = granted.skips;
    next.state.currentWeekKey = weekKeyAfter(weekKey);
  }

  // --- 4. streak, last -----------------------------------------------------
  if (anchored) {
    next.state.currentStreak += 1;
  } else if (next.state.currentStreak > 0 && graceRemaining(next, weekKey, cfg) > 0) {
    // Held, not advanced. Automatic and silent; nobody is asked.
    next.graceDays = [...next.graceDays, {
      id: 'grace:' + D, appDate: D, weekKey, at: boundaryInstant, streakHeld: next.state.currentStreak,
    }];
  } else {
    next.state.currentStreak = 0;
  }
  // A timer forgotten overnight must not hide the morning's card.
  next.state.activeTimer = null;
  next.state.lastSettledAppDate = D;
  return next;
}

/**
 * Lazy, idempotent rollover. Settles every elapsed boundary in order.
 * Never scheduled: the caller runs this on app open.
 *
 * A backward clock jump (now < lastProcessedTimestamp) processes nothing and
 * undoes nothing — the same world object is returned.
 */
export function rollover(world, nowMs, cfg) {
  if (!(nowMs > world.state.lastProcessedTimestamp)) return world;

  let next = world;
  for (const b of boundariesBetween(world.state.lastProcessedTimestamp, nowMs, cfg)) {
    next = settleDayClose(next, b.closingAppDate, b.instant, cfg);
  }
  if (next === world) next = clone(world);
  else next = clone(next);
  next.state.lastProcessedTimestamp = nowMs;
  return next;
}

/* ------------------------------------------------------------------ *
 * Records — the ratchet that replaced spending                        *
 * ------------------------------------------------------------------ */

/**
 * Every anchored app-day, oldest first.
 *
 * The streak is derived here rather than read from state, because `state`
 * only remembers the CURRENT run. The ledger remembers all of them, so the
 * records below survive a broken streak, a catch-up, and a restore.
 */
function anchoredDays(world, cfg) {
  const days = new Set();
  for (const c of world.completions) {
    if (isLive(c) && isAnchor(c, cfg)) days.add(c.appDate);
  }
  return [...days].sort();
}

/**
 * Walk the anchored days and emit every unbroken run as
 * { start, end, length }. A gap ends a run unless every day in it was a grace
 * day — the same rule settlement uses. `length` counts anchored days only, so
 * it matches the streak, which a grace day holds rather than advances.
 */
export function streakRuns(world, cfg) {
  const days = anchoredDays(world, cfg);
  const held = new Set((world.graceDays ?? []).map((g) => g.appDate));
  const runs = [];

  for (const day of days) {
    const run = runs.at(-1);
    let expected = run && addDays(run.end, 1);
    while (held.has(expected) && expected < day) expected = addDays(expected, 1);
    if (run && expected === day) {
      run.end = day;
      run.length += 1;
    } else {
      runs.push({ start: day, end: day, length: 1 });
    }
  }
  return runs;
}

/**
 * Net points per week: what was earned, less what the misses cost, plus
 * whatever skips handed back.
 */
function weekNets(world) {
  const weeks = new Map();
  const weekOf = (key) => {
    if (!weeks.has(key)) weeks.set(key, { weekKey: key, earned: 0, penalised: 0, refunded: 0 });
    return weeks.get(key);
  };
  for (const c of world.completions) {
    if (isLive(c)) weekOf(c.weekKey).earned += c.pointsAwarded ?? 0;
  }
  for (const f of world.failures) {
    const week = weekOf(f.incurredWeekKey);
    week.penalised += f.actualDeduction;
    if (f.resolvedVia === 'skip') week.refunded += f.actualDeduction;
  }
  return [...weeks.values()].map((w) => ({ ...w, net: w.earned - w.penalised + w.refunded }));
}

const longestOf = (runs) => Math.max(0, ...runs.map((r) => r.length));

/**
 * What this completion just achieved, by comparing the world either side of it.
 *
 * The streak only moves at a day close, when nobody is looking, so a tier-up is
 * reported on the first completion of the day after: rewards fire on finishing
 * something, never on opening the app.
 */
export function milestonesOf(before, after, completion, cfg) {
  const out = [];
  const { appDate: day, weekKey, taskId } = completion;
  const streak = before.state.currentStreak;

  const firstToday = !before.completions.some((c) => c.appDate === day);
  if (firstToday && streak > 0 && anchoredOn(before, addDays(day, -1), cfg)) {
    const tier = tierFor(streak, cfg);
    if (tier.name !== tierFor(streak - 1, cfg).name) {
      const top = cfg.streak.tiers.at(-1);
      const firstEver = tier.name === top.name && longestOf(streakRuns(before, cfg).slice(0, -1)) < top.at;
      out.push({ kind: firstEver ? 'first-top-tier' : 'tier-up', label: tier.name });
    }
  }

  const task = cfg.tasks[taskId];
  if (task?.type === 'quota') {
    const count = (w) => completionsOfTaskInWeek(w, taskId, weekKey).length;
    if (count(before) < task.target && count(after) >= task.target) {
      out.push({ kind: 'quota', label: task.label, target: task.target });
    }
  }

  // Records fire on the day they are passed, not on every day after.
  if (!anchoredOn(before, day, cfg) && anchoredOn(after, day, cfg)) {
    const runs = streakRuns(after, cfg);
    const best = longestOf(runs.slice(0, -1));
    if (best > 0 && runs.at(-1).length === best + 1) out.push({ kind: 'streak-record', days: best + 1 });
  }
  const netOf = (w) => weekNets(w).find((x) => x.weekKey === weekKey)?.net ?? 0;
  const bestOther = Math.max(0, ...weekNets(after).filter((w) => w.weekKey !== weekKey).map((w) => w.net));
  if (bestOther > 0 && netOf(before) <= bestOther && netOf(after) > bestOther) {
    out.push({ kind: 'best-week', net: netOf(after) });
  }
  return out;
}

/**
 * Records, derived on every read and stored nowhere.
 *
 * A stored record would need to be maintained at every write and would drift
 * the first time a completion was voided or a backup restored. Deriving costs
 * one pass over a ledger that is small by construction.
 */
export function records(world, cfg) {
  const runs = streakRuns(world, cfg);
  const topTier = cfg.streak.tiers.at(-1);
  const beyondAt = topTier?.at ?? Infinity;

  // Longest streak ever, and the tier that run reached at its peak.
  let longest = { length: 0, start: null, end: null };
  for (const run of runs) if (run.length > longest.length) longest = run;
  const longestTier = longest.length > 0 ? tierFor(longest.length, cfg) : null;

  // Longest run of consecutive days spent AT the top rung. A 10-day streak
  // contributes 10 - 7 + 1 = 4 such days, not 10.
  let longestTop = 0;
  for (const run of runs) {
    if (run.length >= beyondAt) longestTop = Math.max(longestTop, run.length - beyondAt + 1);
  }

  let bestWeek = null;
  for (const week of weekNets(world)) if (!bestWeek || week.net > bestWeek.net) bestWeek = week;

  const current = world.state.currentStreak;
  // A day anchored but not yet closed already extends the run, so comparing the
  // settled streak alone would call today's own progress a record to chase.
  const last = runs.at(-1);
  const live = last && last.end > (world.state.lastSettledAppDate ?? '') ? last.length : current;
  return {
    longestStreak: {
      days: longest.length,
      start: longest.start,
      end: longest.end,
      tierName: longestTier?.name ?? null,
      multiplier: longestTier?.multiplier ?? null,
    },
    longestTopTierRun: { days: longestTop, label: topTier?.name ?? null, threshold: beyondAt },
    bestWeek,
    current,
    // The gap, stated plainly: positive means there is a record to beat.
    behindRecordBy: Math.max(0, longest.length - live),
    isRecordNow: live > 0 && live >= longest.length,
  };
}

/* ------------------------------------------------------------------ *
 * Views — pure derivations the UI will render in stage 2              *
 * ------------------------------------------------------------------ */

/**
 * Today's bonus points, gate-aware.
 *
 * The anchor gate is knowable NOW, so a locked day reports `locked: true`
 * rather than advertising points settlement is guaranteed to award as 0. The
 * weekly cap stays an estimate; the tier cannot drift, being fixed for the
 * whole app-day.
 */
export function pendingSummary(world, nowMs, cfg) {
  const appDate = appDateOf(nowMs, cfg);
  const weekKey = weekKeyOf(appDate, cfg);
  const tier = tierFor(world.state.currentStreak, cfg);
  const unsettled = completionsOnDay(world, appDate).filter(
    (c) => c.taskType === 'bonus' && c.pointsAwarded === null,
  );
  const pending = unsettled.reduce((sum, c) => sum + award(cfg.tasks[c.taskId]?.points ?? 0, tier), 0);
  const anchoredToday = anchoredOn(world, appDate, cfg);
  return {
    appDate,
    pending,
    count: unsettled.length,
    anchoredToday,
    locked: cfg.bonusRequiresAnchor && !anchoredToday,
    headroom: bonusHeadroom(world, weekKey, cfg),
    tier,
  };
}

/**
 * Open failures collapsed for display.
 *
 * Grouped on (taskId, penalty, actualDeduction), because rows in a group must
 * be interchangeable when a skip is spent against one of them: a part-done
 * launch costs less than a missed one, and old rows may carry a floor clamp. Sorted by what a skip actually returns.
 */
export function groupedFailures(world) {
  const groups = new Map();
  for (const f of openFailures(world)) {
    const key = f.taskId + '|' + f.penalty + '|' + f.actualDeduction;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        taskId: f.taskId,
        label: f.label,
        penalty: f.penalty,
        actualDeduction: f.actualDeduction,
        count: 0,
        ids: [],
      });
    }
    const g = groups.get(key);
    g.count += 1;
    g.ids.push(f.id);
  }
  return [...groups.values()]
    .map((g) => ({ ...g, totalPenalty: g.penalty * g.count, totalActual: g.actualDeduction * g.count }))
    .sort(
      (a, b) =>
        b.actualDeduction - a.actualDeduction ||
        b.penalty - a.penalty ||
        a.taskId.localeCompare(b.taskId),
    );
}


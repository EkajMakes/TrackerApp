/**
 * config.js — load, validate and freeze config.json.
 *
 * Validation and normalisation are PURE: they take the parsed object and
 * return a frozen config or throw. loadConfig() takes an injected fetch, so
 * this module performs no ambient I/O and stays testable under node --test.
 *
 * Every tunable value lives in config.json and is never duplicated in code
 * (CLAUDE.md rule 10). A broken economy must not boot (rule 11).
 */

import { parseClock } from './schedule.js';
import { WEEKDAYS } from './time.js';

export const TASK_TYPES = ['quota', 'daily', 'sequence', 'target', 'bonus', 'tracker'];
export const PENALTY_TYPES = ['quota', 'daily', 'sequence'];
/** The treatments ui/fx.js knows how to draw, calmest first. */
export const FX_NAMES = ['none', 'spark', 'ember', 'flicker', 'flames', 'roar', 'storm', 'raging'];

export class ConfigError extends Error {
  constructor(problems) {
    super(
      'config.json is invalid — refusing to boot a broken economy:\n  - ' + problems.join('\n  - '),
    );
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

function isPositiveInt(v) {
  return Number.isInteger(v) && v > 0;
}

function isNonNegativeNumber(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/**
 * Validate and normalise. Collects every problem before throwing, so one run
 * reports the whole list rather than only the first offender.
 */
export function validateConfig(raw) {
  const problems = [];
  const fail = (msg) => problems.push(msg);

  if (!raw || typeof raw !== 'object') throw new ConfigError(['config is not an object']);

  // --- global values -------------------------------------------------------
  const db = raw.dayBoundary;
  if (!db || !Number.isInteger(db.hour) || db.hour < 0 || db.hour > 23) {
    fail('dayBoundary.hour must be an integer 0-23');
  }
  if (!db || typeof db.timezone !== 'string' || !db.timezone.includes('/')) {
    fail('dayBoundary.timezone must be an IANA identifier such as "America/Chicago"');
  } else {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: db.timezone });
    } catch {
      fail('dayBoundary.timezone "' + db.timezone + '" is not a timezone this runtime knows');
    }
  }
  if (WEEKDAYS.indexOf(String(raw.weekStart ?? '').slice(0, 3).toLowerCase()) === -1) {
    fail('weekStart must be a weekday name such as "monday"');
  }
  // The clamp is gone from the engine, so a number here would be a promise
  // nothing keeps. Refuse it rather than silently ignore it.
  if (raw.balanceFloor !== null) fail('balanceFloor must be null — the floor was removed in stage 7');
  if (!isNonNegativeNumber(raw.penaltyRatio)) fail('penaltyRatio must be a number >= 0');
  if (!Number.isInteger(raw.graceDaysPerWeek) || raw.graceDaysPerWeek < 0) {
    fail('graceDaysPerWeek must be an integer >= 0');
  }
  if (!isNonNegativeNumber(raw.bonusWeeklyCap)) fail('bonusWeeklyCap must be >= 0');
  if (!Number.isInteger(raw.skipsPerWeek) || raw.skipsPerWeek < 0) {
    fail('skipsPerWeek must be an integer >= 0');
  }
  if (typeof raw.bonusRequiresAnchor !== 'boolean') fail('bonusRequiresAnchor must be a boolean');
  if (raw.undosPerDay !== undefined && (!Number.isInteger(raw.undosPerDay) || raw.undosPerDay < 0)) {
    fail('undosPerDay must be an integer >= 0');
  }
  if (raw.resetsAllowed !== null && (!Number.isInteger(raw.resetsAllowed) || raw.resetsAllowed < 0)) {
    fail('resetsAllowed must be null (unlimited) or an integer >= 0');
  }

  if (raw.greetings !== undefined && !(Array.isArray(raw.greetings) && raw.greetings.every((g) => typeof g === 'string'))) {
    fail('greetings must be a list of text');
  }

  const custom = raw.customTasks;
  if (!isPositiveInt(custom?.minPoints) || !isPositiveInt(custom?.maxPoints)
    || custom.minPoints > custom.maxPoints) {
    fail('customTasks needs integer minPoints and maxPoints, with min <= max');
  }
  if (!isPositiveInt(custom?.maxActive)) fail('customTasks.maxActive must be a positive integer');
  if (custom?.penalized !== false) fail('customTasks.penalized must be false — to-dos are extra credit');

  // Points are a score, not currency. The shop is gone, and a stray `shop` key
  // means a config written for an older build — boot it and the economy on
  // screen would not be the one in the file.
  if ('shop' in raw) {
    fail('shop is no longer supported — points are a score, not currency. Remove the key.');
  }

  // --- tasks ---------------------------------------------------------------
  const tasks = {};
  if (!raw.tasks || typeof raw.tasks !== 'object') {
    fail('tasks must be an object');
  } else {
    for (const [id, t] of Object.entries(raw.tasks)) {
      const where = 'task "' + id + '"';
      if (!t || typeof t !== 'object') {
        fail(where + ' is not an object');
        continue;
      }
      if (!TASK_TYPES.includes(t.type)) {
        fail(where + ' has unknown type "' + t.type + '" (expected ' + TASK_TYPES.join(' | ') + ')');
        continue;
      }
      if (typeof t.label !== 'string' || !t.label) fail(where + ' needs a label');
      if (!isNonNegativeNumber(t.points)) fail(where + ' needs numeric points >= 0');

      // Rule 11: the penalty is derived. Stating a different one is an error.
      const penalty = PENALTY_TYPES.includes(t.type) ? Math.round(t.points * raw.penaltyRatio) : undefined;
      if (penalty !== undefined && t.penalty !== undefined && t.penalty !== penalty) {
        fail(where + ' has penalty ' + t.penalty + ' — penalty must equal round(points * penaltyRatio) = ' + penalty);
      }
      if ((t.type === 'quota' || t.type === 'target') && !isPositiveInt(t.target)) {
        fail(where + ' is a ' + t.type + ' task and needs an integer target > 0');
      }
      if (t.type === 'target' && !isNonNegativeNumber(t.targetBonus)) {
        fail(where + ' is a target task and needs a numeric targetBonus');
      }
      if ((t.type === 'bonus' || t.dailyCap !== undefined) && !isPositiveInt(t.dailyCap)) {
        fail(where + ' needs an integer dailyCap > 0');
      }
      if (t.doubleDayBonus !== undefined && !(t.type === 'quota' && isNonNegativeNumber(t.doubleDayBonus))) {
        fail(where + ' has a doubleDayBonus, which must be a number >= 0 on a quota task');
      }
      if (t.type === 'sequence') {
        const steps = Array.isArray(t.steps) ? t.steps : [];
        if (!steps.length) fail(where + ' is a sequence and needs a non-empty steps array');
        if (steps.some((s) => !s?.id || !s.label)) fail(where + ' has a step without an id and label');
        if (new Set(steps.map((s) => s?.id)).size !== steps.length) fail(where + ' has duplicate step ids');
        if (steps.some((s) => s?.capture !== undefined && s.capture !== 'number')) {
          fail(where + ' has a step whose capture is not "number"');
        }
      }
      if (t.scheduleBlock !== undefined) {
        try {
          parseClock(t.scheduleBlock);
        } catch (err) {
          fail(where + ' scheduleBlock: ' + err.message);
        }
      }
      if (t.type === 'daily' && t.dailyTarget !== undefined && !isPositiveInt(t.dailyTarget)) {
        fail(where + ' has dailyTarget ' + t.dailyTarget + '; it must be a positive integer');
      }
      if (t.pool !== undefined && (!Array.isArray(t.pool) || t.pool.length === 0)) {
        fail(where + ' has a pool that is not a non-empty array');
      }

      // rosters and per-weekday flags
      if (t.days !== 'all') {
        if (!Array.isArray(t.days) || t.days.length === 0) {
          fail(where + ' days must be "all" or a non-empty weekday array');
        } else {
          for (const d of t.days) {
            if (!WEEKDAYS.includes(d)) fail(where + ' has unknown weekday "' + d + '" in days');
          }
        }
      }
      for (const key of ['dayFlags', 'dayLabels']) {
        if (t[key] === undefined) continue;
        if (typeof t[key] !== 'object' || t[key] === null) {
          fail(where + ' ' + key + ' must be an object keyed by weekday');
        } else {
          for (const d of Object.keys(t[key])) {
            if (!WEEKDAYS.includes(d)) fail(where + ' has unknown weekday "' + d + '" in ' + key);
          }
        }
      }

      tasks[id] = {
        ...t,
        id,
        anchor: t.anchor === true,
        ...(penalty === undefined ? {} : { penalty }),
        // dailyTarget defaults to 1 when absent on a daily task.
        ...(t.type === 'daily' ? { dailyTarget: t.dailyTarget ?? 1 } : {}),
      };
    }
  }

  // --- streak tiers --------------------------------------------------------
  const tiers = raw.streak?.tiers;
  if (!Array.isArray(tiers) || tiers.length === 0) {
    fail('streak.tiers must be a non-empty array');
  } else {
    let prev = -Infinity;
    for (const tier of tiers) {
      // `at: 0` is the floor tier (Cold) — a legitimate rung, not a mistake.
      if (!Number.isInteger(tier?.at) || tier.at < 0) {
        fail('streak tier "' + tier?.name + '" needs an integer at >= 0');
      }
      if (typeof tier?.name !== 'string' || !tier.name) fail('every streak tier needs a name');
      if (!(typeof tier?.multiplier === 'number' && tier.multiplier >= 1)) {
        fail('streak tier "' + tier?.name + '" needs a multiplier >= 1');
      }
      if (tier?.color !== undefined && !/^#[0-9a-fA-F]{3,8}$/.test(tier.color)) {
        fail('streak tier "' + tier?.name + '" has a color that is not a hex value');
      }
      if (!FX_NAMES.includes(tier?.fx)) {
        fail('streak tier "' + tier?.name + '" needs an fx (' + FX_NAMES.join(' | ') + ')');
      }
      if (tier?.at <= prev) fail('streak.tiers must be sorted ascending by "at"');
      prev = tier?.at;
    }
    if (tiers[0]?.at !== 0) fail('the first streak tier must start at 0 — every streak needs a tier');
  }

  // The open-ended rung above the last tier: the multiplier keeps climbing by
  // `perDay` and stops at `max`.
  const beyond = raw.streak?.beyondTopTier;
  if (beyond !== undefined) {
    if (typeof beyond !== 'object' || beyond === null) {
      fail('streak.beyondTopTier must be an object');
    } else {
      if (!(typeof beyond.perDay === 'number' && beyond.perDay >= 0)) {
        fail('streak.beyondTopTier.perDay must be a number >= 0');
      }
      const top = Array.isArray(tiers) ? tiers.at(-1)?.multiplier : undefined;
      if (!(typeof beyond.max === 'number' && beyond.max >= (top ?? 1))) {
        fail('streak.beyondTopTier.max must be a number >= the top tier multiplier');
      }
    }
  }

  if (problems.length) throw new ConfigError(problems);

  return deepFreeze({ ...raw, tasks });
}

/**
 * Fetch and validate config.json. `fetchImpl` is injected so this module never
 * reaches for an ambient global; the service worker is network-first for this
 * URL so a reload while online always picks up a retune.
 */
export async function loadConfig(fetchImpl, url = './config.json') {
  const res = await fetchImpl(url, { cache: 'no-store' });
  if (!res.ok) throw new Error('could not load ' + url + ': HTTP ' + res.status);
  return validateConfig(await res.json());
}

/* ------------------------------------------------------------------ *
 * Small readers, so no caller has to poke at raw config shapes        *
 * ------------------------------------------------------------------ */

export function taskList(cfg) {
  return Object.values(cfg.tasks);
}

export function tasksOfType(cfg, type) {
  return taskList(cfg).filter((t) => t.type === type);
}

export function isRostered(task, weekday) {
  return task.days === 'all' || task.days.includes(weekday);
}

export function dailyTargetOf(task) {
  return task.dailyTarget ?? 1;
}

export function dayFlagOf(task, weekday) {
  return task.dayFlags?.[weekday] ?? null;
}

/** What a task is called today: `focus` is "Film & script" on Monday. */
export function labelOf(task, weekday) {
  return task.dayLabels?.[weekday] ?? task.label;
}

/**
 * now.js — PURE. Picks the single next action, and words the transition line.
 *
 * No DOM, no IndexedDB, no Date.now(). The order of the branches in pickNow is
 * the feature: the user never has to choose, so the choice has to be right.
 */

import { appDateOf, parseDate, wallToInstant, weekKeyOf, weekdayOf } from './time.js';
import { PENALTY_TYPES, dailyTargetOf, isRostered, taskList } from './config.js';
import { formatDuration, parseClock, scheduleForDay } from './schedule.js';
import { completionsOfTaskInWeek, completionsOfTaskOnDay, currentStep, customTask } from './scoring.js';

const MIN = 60000;
const ENDING_MS = 10 * MIN;
const STARTING_MS = 5 * MIN;

/**
 * The task a block is for, or null for meals, breaks and rest.
 *
 * A task due every day owns the block at its `scheduleBlock`, whatever that
 * block is filed under: the 3pm focus block is "content" on Monday and "ccna"
 * on Thursday. A quota is matched by category only, because quotas have rest
 * days: Wednesday's 07:00 walk starts exactly when gym would.
 */
export function taskForBlock(block, tasks) {
  return tasks.find((t) =>
    t.type !== 'quota' && t.scheduleBlock && parseClock(t.scheduleBlock) === block.startMin)
    ?? tasks.find((t) => t.id === block.category)
    ?? null;
}

/**
 * { kind, task, block, startedAt } where kind is
 * 'running' | 'active' | 'open' | 'next' | 'done'.
 */
export function pickNow(world, schedule, nowMs, cfg) {
  const appDate = appDateOf(nowMs, cfg);
  const weekKey = weekKeyOf(appDate, cfg);
  const weekday = weekdayOf(appDate);
  const tasks = taskList(cfg).filter((t) => PENALTY_TYPES.includes(t.type) && isRostered(t, weekday));

  const doneToday = (t) => completionsOfTaskOnDay(world, t.id, appDate).length;
  const weekMet = (t) => completionsOfTaskInWeek(world, t.id, weekKey).length >= t.target;
  /** Is the task finished, as far as its nth block of the day is concerned? */
  const finished = (t, nth) => {
    if (t.type === 'sequence') return currentStep(world, t, appDate) === null;
    if (t.type === 'daily') return doneToday(t) >= dailyTargetOf(t);
    return doneToday(t) >= Math.min(nth, t.dailyCap ?? 1) || (weekMet(t) && !t.extraEarnsPoints);
  };
  const required = (t) => !finished(t, 1) && !(t.type === 'quota' && weekMet(t));

  const nth = new Map();
  const blocks = scheduleForDay(schedule, appDate, nowMs, cfg).blocks.map((block) => {
    const task = taskForBlock(block, tasks);
    if (task) nth.set(task.id, (nth.get(task.id) ?? 0) + 1);
    return { ...block, task, wanted: task !== null && !finished(task, nth.get(task.id)) };
  });
  const opensAt = (t) => {
    const minutes = parseClock(t.scheduleBlock);
    return wallToInstant(
      { ...parseDate(appDate), hour: Math.floor(minutes / 60), minute: minutes % 60 },
      cfg.dayBoundary.timezone,
    );
  };
  const blockOf = (t) =>
    blocks.find((b) => b.task === t && b.state === 'current')
    ?? blocks.find((b) => b.task === t && b.start === opensAt(t))
    ?? blocks.find((b) => b.task === t)
    ?? null;

  const timer = world.state.activeTimer;
  const timed = timer && (cfg.tasks[timer.taskId] ?? customTask(world, timer.taskId));
  if (timed) return { kind: 'running', task: timed, block: blockOf(timed), startedAt: timer.startedAt };

  const current = blocks.find((b) => b.state === 'current' && b.wanted);
  if (current) return { kind: 'active', task: current.task, block: current };

  // A task with no block today is resting, not late. With no schedule at all,
  // config's own block times are the best plan there is.
  const due = tasks.filter((t) => t.scheduleBlock && required(t) && (!blocks.length || nth.has(t.id)));
  const [open] = due
    .filter((t) => t.anchor && opensAt(t) <= nowMs)
    .sort((a, b) => b.points - a.points || opensAt(a) - opensAt(b));
  if (open) return { kind: 'open', task: open, block: blockOf(open) };

  const next = blocks.find((b) => b.state === 'future' && b.wanted);
  if (next) return { kind: 'next', task: next.task, block: next };

  // Launch is not an anchor, but it still costs points when it is missed, so
  // "done" would be a lie while it is open.
  if (due.length) return { kind: 'open', task: due[0], block: blockOf(due[0]) };
  return { kind: 'done', task: null, block: null };
}

/**
 * "CCNA — labs · 34 min left", or "Job applications starts in 12 min".
 * `level` drives the colour: 'ending' inside ten minutes of a block's end,
 * 'starting' inside five of the next one.
 */
export function transitionView(schedule, nowMs, cfg) {
  const day = scheduleForDay(schedule, appDateOf(nowMs, cfg), nowMs, cfg);
  const { current, next } = day;
  const startsSoon = next !== null && next.start - nowMs <= STARTING_MS;
  if (current) {
    const endsSoon = current.end - nowMs <= ENDING_MS;
    return {
      text: `${current.label} · ${current.remainingLabel}`,
      level: startsSoon ? 'starting' : endsSoon ? 'ending' : null,
    };
  }
  if (next) {
    return {
      text: `${next.label} starts in ${formatDuration(next.start - nowMs)}`,
      level: startsSoon ? 'starting' : null,
    };
  }
  return { text: day.empty ? 'Nothing scheduled' : 'Nothing left on today’s schedule', level: null };
}

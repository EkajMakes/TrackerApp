import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';

import { PENALTY_TYPES, taskList } from '../js/config.js';
import { pickNow, transitionView } from '../js/now.js';
import { completeTaskAction, loadView, openTracker, startTimerAction, stopTimerAction } from '../js/rollover.js';
import {
  completeTask, completionsOfTaskInWeek, records, rollover, saveCustomTask, spendSkip, tierFor, undoCompletion,
} from '../js/scoring.js';
import { addDays } from '../js/time.js';
import { headerView, infoView, nowView, quoteFor, todayView } from '../js/views.js';
import { at, cfg, done, freshWorld, makeConfig, onlyTasks, readJson } from './helpers.js';

const MON = '2026-09-07';
const TUE = '2026-09-08';
const WED = '2026-09-09';
const THU = '2026-09-10';
const SUN = '2026-09-13';
const NEXT_MON = '2026-09-14';
const schedule = readJson('schedule.json');

const launchDay = (w, day, config = cfg) => {
  let next = done(w, 'launch', day, { hour: 6, minute: 46, value: 180, config });
  next = done(next, 'launch', day, { hour: 9, minute: 5, config });
  return done(next, 'launch', day, { hour: 9, minute: 15, config });
};

/* ---------------- config ---------------- */

test('penalty equals round(points * penaltyRatio) for every task that carries one', () => {
  const penalised = taskList(cfg).filter((t) => PENALTY_TYPES.includes(t.type));
  assert.deepEqual(penalised.map((t) => t.id), ['launch', 'gym', 'ccna', 'content', 'jobs', 'focus', 'stream']);
  for (const t of penalised) assert.equal(t.penalty, Math.round(t.points * cfg.penaltyRatio), t.id);
});

test('config refuses a floor, a bad ratio and a sequence without steps', () => {
  assert.throws(() => makeConfig((raw) => { raw.balanceFloor = -1000; }), /balanceFloor/);
  assert.throws(() => makeConfig((raw) => { raw.penaltyRatio = 'half'; }), /penaltyRatio/);
  assert.throws(() => makeConfig((raw) => { raw.tasks.launch.steps = []; }), /steps/);
});

/* ---------------- Now: one test per branch ---------------- */

test('Now: the block running right now wins', () => {
  const pick = pickNow(freshWorld(MON), schedule, at(MON, 13, 30), cfg);
  assert.deepEqual([pick.kind, pick.task.id, pick.block.label], ['active', 'jobs', 'Job applications']);
});

test('Now: between blocks, the overdue anchor worth most', () => {
  let w = freshWorld(MON);
  const pick = () => pickNow(w, schedule, at(MON, 14, 45), cfg);
  assert.deepEqual([pick().kind, pick().task.id], ['open', 'gym'], '25 points, and earlier than ccna');
  w = done(w, 'gym', MON, { hour: 8 });
  assert.equal(pick().task.id, 'ccna');
  w = done(w, 'ccna', MON, { hour: 10 });
  assert.equal(pick().task.id, 'content', '22 beats jobs at 20');
});

test('Now: with nothing overdue, the next block and its start time', () => {
  const now = at(MON, 6, 0);
  const view = nowView(freshWorld(MON, cfg, 5), now, cfg, schedule);
  assert.deepEqual([view.kind, view.task.id, view.kicker], ['next', 'launch', 'Next up at 6:45']);
});

test('Now: with everything finished, done', () => {
  let w = launchDay(freshWorld(MON), MON);
  for (const id of ['gym', 'ccna', 'ccna', 'content', 'jobs', 'focus', 'stream']) {
    w = done(w, id, MON, { hour: 10, minute: w.completions.length });
  }
  const view = nowView(w, at(MON, 22, 0), cfg, schedule);
  assert.deepEqual([view.kind, view.title, view.task], ['done', 'Everything is done', null]);
});

test('Now: a rest day never asks for the thing being rested from', () => {
  // Wednesday 07:00 is a walk, at exactly the time gym would be.
  for (const hour of [7, 14]) {
    const pick = pickNow(freshWorld(WED), schedule, at(WED, hour, 45), cfg);
    assert.notEqual(pick.task.id, 'gym', `at ${hour}:45`);
  }
  assert.notEqual(pickNow(freshWorld(SUN), schedule, at(SUN, 10, 0), cfg).task?.id, 'ccna');
});

/* ---------------- the Start timer ---------------- */

test('a running timer survives a reload, because only its start is stored', async () => {
  const factory = new IDBFactory();
  const first = await openTracker(factory, cfg, at(MON, 7), { name: 'timer' });
  await startTimerAction(first.db, cfg, at(MON, 7, 5), 'gym');
  first.db.close();

  const second = await openTracker(factory, cfg, at(MON, 7, 30), { name: 'timer' });
  const { view } = await loadView(second.db, cfg, at(MON, 7, 30), { schedule });
  assert.equal(view.nowCard.kind, 'running');
  assert.equal(view.nowCard.task.id, 'gym');
  assert.deepEqual(view.nowCard.timer, { elapsed: '25:00', canStop: true });
});

test('the quiet line waits for exactly five minutes', async () => {
  const { db } = await openTracker(new IDBFactory(), cfg, at(MON, 7), { name: 'five' });
  const { world } = await startTimerAction(db, cfg, at(MON, 7), 'gym');
  assert.equal(nowView(world, at(MON, 7, 5) - 1, cfg, schedule).timer.canStop, false);
  assert.equal(nowView(world, at(MON, 7, 5), cfg, schedule).timer.canStop, true);
});

test('stopping records nothing and moves no points', async () => {
  const { db, world: before } = await openTracker(new IDBFactory(), cfg, at(MON, 7), { name: 'stop' });
  await startTimerAction(db, cfg, at(MON, 7), 'gym');
  const { world } = await stopTimerAction(db, cfg, at(MON, 7, 6));
  assert.equal(world.state.activeTimer, null);
  assert.equal(world.state.balance, before.state.balance);
  for (const name of ['completions', 'failures', 'skips', 'missedTargets', 'graceDays']) {
    assert.deepEqual(world[name], before[name], name);
  }
});

test('finishing the timed task clears its timer', async () => {
  const { db } = await openTracker(new IDBFactory(), cfg, at(MON, 7), { name: 'finish' });
  await startTimerAction(db, cfg, at(MON, 7), 'gym');
  const { world } = await completeTaskAction(db, cfg, at(MON, 8), { taskId: 'gym' });
  assert.equal(world.state.activeTimer, null);
});

/* ---------------- sequence ---------------- */

test('a sequence pays round(points / steps) per step at the multiplier, in order', () => {
  const w = freshWorld(MON);
  w.state.currentStreak = 5;
  const { multiplier } = tierFor(5, cfg);
  const after = launchDay(w, MON);
  assert.deepEqual(after.completions.map((c) => c.stepId), ['weigh', 'meditate', 'pray']);
  for (const c of after.completions) assert.equal(c.pointsAwarded, Math.round(6 * multiplier));

  const fourth = completeTask(after, { taskId: 'launch', timestamp: at(MON, 10) }, cfg);
  assert.equal(fourth.reason, 'already-done');
  const stale = completeTask(w, { taskId: 'launch', stepId: 'pray', timestamp: at(MON, 7) }, cfg);
  assert.equal(stale.reason, 'not-the-current-step', 'a double tap cannot jump ahead');
});

test('a part-done sequence keeps its points and fails only what was left', () => {
  const c = onlyTasks(['launch']);
  let w = done(freshWorld(MON, c), 'launch', MON, { value: 180, config: c });
  w = rollover(w, at(TUE, 3, 0, c), c);
  assert.equal(w.failures.length, 1);
  assert.equal(w.failures[0].penalty, 6, 'two of three steps of a 9-point penalty');
  assert.equal(w.state.balance, 6 - 6);

  const none = rollover(freshWorld(MON, c), at(TUE, 3, 0, c), c);
  assert.equal(none.state.balance, -9);
  const all = rollover(launchDay(freshWorld(MON, c), MON, c), at(TUE, 3, 0, c), c);
  assert.deepEqual([all.failures.length, all.state.balance], [0, 18]);
});

test('the weigh-in number never touches points, penalty or streak', () => {
  const run = (value) => {
    const w = done(freshWorld(MON), 'launch', MON, { value });
    const { completions, ...rest } = rollover(w, at(TUE, 3), cfg);
    return { rest, points: completions.map((c) => c.pointsAwarded) };
  };
  assert.deepEqual(run(140), run(260));
  const blank = completeTask(freshWorld(MON), { taskId: 'launch', timestamp: at(MON, 7) }, cfg);
  assert.equal(blank.reason, 'needs-a-number');
});

/* ---------------- CCNA twice a day ---------------- */

test('the second CCNA pays points plus the bonus, the third nothing', () => {
  const w = freshWorld(MON);
  w.state.currentStreak = 3;
  const { multiplier } = tierFor(3, cfg);
  let after = done(w, 'ccna', MON, { hour: 10 });
  const row = (world) => todayView(world, at(MON, 12), cfg).tasks.find((t) => t.id === 'ccna');
  assert.equal(row(after).studyAgain, 'Study again today for +15');
  after = done(after, 'ccna', MON, { hour: 11 });
  assert.equal(row(after).studyAgain, null);
  after = done(after, 'ccna', MON, { hour: 12 });

  assert.deepEqual(
    after.completions.map((c) => c.pointsAwarded),
    [Math.round(25 * multiplier), Math.round(40 * multiplier), 0],
  );
  assert.equal(after.completions[2].gateReason, 'daily-cap', 'recorded, unpaid');
  assert.equal(completionsOfTaskInWeek(after, 'ccna', MON).length, 2, 'so it cannot fill the quota either');
});

/* ---------------- grace days ---------------- */

const graceCfg = onlyTasks(['jobs']);
const held = () => {
  let w = done(freshWorld(MON, graceCfg), 'jobs', MON, { config: graceCfg });
  w = rollover(w, at(TUE, 3, 0, graceCfg), graceCfg);
  assert.equal(w.state.currentStreak, 1);
  return rollover(w, at(WED, 3, 0, graceCfg), graceCfg); // Tuesday missed
};

test('a grace day holds the streak through one miss, and says so once', () => {
  let w = held();
  assert.equal(w.state.currentStreak, 1, 'held, not advanced');
  assert.equal(w.graceDays.length, 1);
  assert.equal(w.failures.length, 1, 'the miss itself still costs its points');

  let header = headerView(w, at(WED, 9), graceCfg, schedule);
  assert.equal(header.graceRemaining, 0);
  assert.equal(header.graceNotice, 'Yesterday was a miss. Your 1-day streak is intact — grace day used, back Monday.');
  w = done(w, 'jobs', WED, { config: graceCfg });
  assert.equal(headerView(w, at(WED, 10), graceCfg, schedule).graceNotice, null);

  w = rollover(w, at(THU, 3), graceCfg);
  assert.equal(w.state.currentStreak, 2);
  assert.equal(records(w, graceCfg).longestStreak.days, 2, 'records bridge the gap the same way');
});

test('a second miss in the same week resets; a new week brings a new grace day', () => {
  let w = rollover(held(), at(THU, 3), graceCfg); // Wednesday missed too
  assert.equal(w.state.currentStreak, 0);
  assert.equal(w.graceDays.length, 1, 'one per week');

  for (const d of [THU, '2026-09-11', '2026-09-12', SUN]) {
    w = done(rollover(w, at(d, 8), graceCfg), 'jobs', d, { config: graceCfg });
  }
  w = rollover(w, at('2026-09-15', 3), graceCfg); // the next Monday missed
  assert.equal(w.state.currentStreak, 4, 'forgiven again');
  assert.deepEqual(w.graceDays.map((g) => g.weekKey), [MON, NEXT_MON]);
});

test('no streak means no grace day is spent', () => {
  const w = rollover(freshWorld(MON, graceCfg), at(TUE, 3), graceCfg);
  assert.equal(w.graceDays.length, 0);
});

/* ---------------- quotes ---------------- */

const quotes = readJson('quotes.json');

test('quotes.json has at least 120 distinct, attributed quotes', () => {
  assert.ok(quotes.length >= 120);
  assert.equal(new Set(quotes.map((q) => q.text)).size, quotes.length);
  assert.ok(quotes.every((q) => q.text && q.by));
});

test('the quote holds all app-day and changes at 2am, not midnight', () => {
  const w = freshWorld(MON);
  const shown = (now, extra = {}) => infoView(w, now, cfg, { quotes, ...extra }).quote;
  assert.equal(shown(at(MON, 9)), shown(at(MON, 23)));
  assert.equal(shown(at(MON, 9)), shown(at(TUE, 1, 59)));
  assert.notEqual(shown(at(MON, 9)), shown(at(TUE, 2, 1)));

  // "Another" moves today's and leaves tomorrow's alone.
  const quotePeek = { appDate: MON, steps: 3 };
  assert.notEqual(shown(at(MON, 9), { quotePeek }), shown(at(MON, 9)));
  assert.equal(shown(at(TUE, 9), { quotePeek }), shown(at(TUE, 9)));
});

test('every quote is seen before any repeats', () => {
  const seen = new Set(quotes.map((_, i) => quoteFor(quotes, addDays(MON, i)).text));
  assert.equal(seen.size, quotes.length);
  assert.equal(quoteFor(quotes, addDays(MON, quotes.length)), quoteFor(quotes, MON));
});

/* ---------------- custom to-dos ---------------- */

const save = (w, entry, minute = 0) => saveCustomTask(w, entry, at(MON, 9, minute), cfg);

test('a to-do pays what it was worth, is never penalised and never anchors', () => {
  const todo = { label: 'Call the bank', points: 40 };
  const w = save(freshWorld(MON), todo).world;
  w.state.currentStreak = 1;
  const { id } = w.customTasks[0];

  const before = rollover(w, at(TUE, 3), cfg);
  assert.ok(before.failures.every((f) => f.taskId !== id), 'left undone, it costs nothing');

  let after = done(w, id, MON, { hour: 12 });
  assert.equal(after.completions[0].pointsAwarded, 42, '40 at 1.05x');
  assert.equal(completeTask(after, { taskId: id, timestamp: at(MON, 13) }, cfg).reason, 'already-done');

  after = save(after, { id, label: 'Call the bank', points: 100 }, 30).world;
  assert.equal(after.completions[0].pointsAwarded, 42, 'editing afterwards changes nothing');
  assert.equal(after.state.balance, 42);

  const noGrace = makeConfig((raw) => { raw.graceDaysPerWeek = 0; });
  assert.equal(rollover(after, at(TUE, 3), noGrace).state.currentStreak, 0, 'not an anchor');
});

test('to-do limits come from config, and undo reopens one', () => {
  let w = freshWorld(MON);
  assert.equal(save(w, { label: '  ', points: 10 }).reason, 'needs-a-label');
  for (const points of [4, 101, 7.5, NaN]) {
    assert.equal(save(w, { label: 'x', points }).reason, 'points-out-of-range', String(points));
  }
  for (let i = 0; i < 12; i += 1) w = save(w, { label: `t${i}`, points: 5 }, i).world;
  assert.equal(save(w, { label: 'one more', points: 5 }, 20).reason, 'max-active');

  const { id } = w.customTasks[0];
  const ticked = done(w, id, MON, { hour: 10 });
  const undone = undoCompletion(ticked, ticked.completions[0].id, at(MON, 11), cfg).world;
  assert.equal(infoView(undone, at(MON, 11), cfg).active.length, 12);
});

/* ---------------- milestones ---------------- */

test('each milestone fires once, and only on finishing something', () => {
  const c = onlyTasks(['gym', 'jobs']);
  let w = freshWorld(MON, c);
  const kinds = [];
  for (let i = 0; i < 9; i += 1) {
    const day = addDays(MON, i);
    w = rollover(w, at(day, 8), c);
    for (const [hour, taskId] of [[9, 'gym'], [10, 'jobs']]) {
      const res = completeTask(w, { taskId, timestamp: at(day, hour) }, c);
      kinds.push(...res.milestones.map((m) => `${i}:${m.kind}`));
      w = res.world;
    }
  }
  assert.deepEqual(kinds.filter((k) => /tier/.test(k)), [
    '1:tier-up', '2:tier-up', '3:tier-up', '4:tier-up', '5:tier-up', '6:tier-up', '7:first-top-tier',
  ]);
  assert.deepEqual(kinds.filter((k) => /quota/.test(k)), ['4:quota']);
});

test('finishing today’s anchor is not reported as falling short of a record', () => {
  let w = done(freshWorld(MON, graceCfg), 'jobs', MON, { config: graceCfg });
  w = rollover(w, at(TUE, 8), graceCfg);
  w = done(w, 'jobs', TUE, { config: graceCfg });
  const r = records(w, graceCfg);
  assert.deepEqual([r.current, r.behindRecordBy, r.isRecordNow], [1, 0, true]);
});

/* ---------------- the transition line ---------------- */

test('the transition line counts down the block and changes level near the edges', () => {
  const line = (day, h, m) => transitionView(schedule, at(day, h, m), cfg);
  assert.deepEqual(line(MON, 11, 41), { text: 'CCNA — labs · 34 min left', level: null });
  assert.equal(line(MON, 12, 5).level, 'ending');
  assert.equal(line(MON, 12, 11).level, 'starting', 'five minutes before the next block');
  assert.deepEqual(line(WED, 8, 18), { text: 'Shower · change starts in 12 min', level: null });
  assert.equal(line(WED, 8, 26).level, 'starting');
});

test('a skip on the new penalties refunds the whole of it', () => {
  const w = rollover(freshWorld(MON), at(NEXT_MON, 3), cfg);
  const gym = w.failures.find((f) => f.taskId === 'gym');
  const res = spendSkip(w, gym.id, at(NEXT_MON, 9));
  assert.equal(res.world.state.balance - w.state.balance, 13);
});

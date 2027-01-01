import test from 'node:test';
import assert from 'node:assert/strict';

import { installDom, StubElement } from './dom-stub.js';
import { rollover, saveCustomTask, startTimer } from '../js/scoring.js';
import { buildView } from '../js/views.js';
import { at, cfg, done, freshWorld, readJson } from './helpers.js';

installDom();
const { renderNow } = await import('../js/ui/now.js');
const { renderToday } = await import('../js/ui/today.js');
const { renderInfo } = await import('../js/ui/info.js');
const { renderOpenTabs } = await import('../js/ui/openTabs.js');
const { renderHistory } = await import('../js/ui/history.js');
const { renderSchedule } = await import('../js/ui/schedule.js');

const MON = '2026-09-07';
const NEXT_MON = '2026-09-14';
const extras = { schedule: readJson('schedule.json'), quotes: readJson('quotes.json'), meta: { resetsUsed: 0 } };

const draw = (render, world, now, ...rest) => {
  const root = new StubElement('section');
  const calls = [];
  const actions = new Proxy({}, { get: (_, name) => (...args) => calls.push([name, ...args]) });
  renderAll(render, root, buildView(world, now, cfg, extras), actions, rest);
  return { root, calls };
};
const renderAll = (render, root, view, actions, rest) => render(root, view, actions, ...rest);
const neglected = () => rollover(freshWorld(MON), at(NEXT_MON, 3), cfg);

test('Now is one card, with a Start button and no count or points', () => {
  const { root, calls } = draw(renderNow, freshWorld(MON), at(MON, 13, 30));
  assert.equal(root.queryAll('.now-card').length, 1);
  assert.equal(root.queryAll('.now-title')[0].textContent, 'Apply for Jobs');
  assert.ok(!/points|pts|\+\d/.test(root.textContent), root.textContent);
  const buttons = root.queryAll('button');
  assert.deepEqual(buttons.map((b) => b.textContent), ['Start', 'Switch']);
  buttons.forEach((b) => b.click());
  assert.deepEqual(calls.map(([name]) => name), ['startTimer', 'switchTask']);
});

test('the greeting is config text on Now only, and the hero is not rebuilt by a repaint', async () => {
  const { renderHero } = await import('../js/ui/header.js');
  const hero = new StubElement('section');
  const text = new StubElement('div');
  hero.querySelector = () => text;
  const { header } = buildView(freshWorld(MON), at(MON, 9), cfg, extras);
  renderHero(hero, header, { small: false, greeting: header.greeting });
  const [name] = text.children;
  assert.match(text.textContent, /^Cold1\.00x/);
  assert.ok(text.textContent.endsWith(cfg.greeting));
  renderHero(hero, header, { small: false, greeting: header.greeting });
  assert.equal(text.children[0], name, 'so typing in progress survives');
  renderHero(hero, header, { small: true, greeting: null });
  assert.ok(!text.textContent.includes(cfg.greeting));
});

test('Now while running shows the clock, Done and Stop', () => {
  const { world } = startTimer(freshWorld(MON), 'jobs', at(MON, 13), cfg);
  const early = draw(renderNow, world, at(MON, 13, 4)).root;
  assert.equal(early.queryAll('.now-elapsed')[0].textContent, '4:00');
  assert.ok(early.queryAll('.now-quiet')[0].classList.contains('is-waiting'));
  const { root, calls } = draw(renderNow, world, at(MON, 13, 6));
  assert.ok(!root.queryAll('.now-quiet')[0].classList.contains('is-waiting'));
  const buttons = root.queryAll('button');
  assert.deepEqual(buttons.map((b) => b.textContent), ['Done', 'Stop', 'Switch']);
  buttons.forEach((b) => b.click());
  assert.deepEqual(calls.map(([name]) => name), ['complete', 'stopTimer', 'switchTask']);
});

test('Switch offers what is still open, never the current card or finished work, and times a to-do', () => {
  let w = done(freshWorld(MON), 'gym', MON);
  w = saveCustomTask(w, { label: 'Call the bank', points: 5 }, at(MON, 9), cfg).world;
  const now = at(MON, 13, 30);
  const { nowCard } = buildView(w, now, cfg, extras);
  const ids = nowCard.others.map((t) => t.id);
  assert.equal(nowCard.task.id, 'jobs');
  assert.ok(ids.includes('ccna') && ids.includes('launch'));
  assert.ok(!ids.includes('jobs') && !ids.includes('gym'));

  const { id } = w.customTasks[0];
  w = startTimer(startTimer(w, 'ccna', at(MON, 13), cfg).world, id, now, cfg).world;
  const after = buildView(w, now + 60000, cfg, extras).nowCard;
  assert.deepEqual([after.kind, after.title, after.timer.elapsed], ['running', 'Call the bank', '1:00']);
  assert.ok(after.others.some((t) => t.id === 'ccna'));
  assert.equal(w.state.balance, 25, 'switching costs nothing');
  assert.equal(done(w, id, MON, { hour: 14 }).state.activeTimer, null);
});

test('a sequence shows its current step and not the ones after it', () => {
  const w = done(freshWorld(MON), 'launch', MON, { hour: 7, value: 180 });
  for (const render of [renderNow, renderToday]) {
    const text = draw(render, w, at(MON, 9, 5)).root.textContent;
    assert.match(text, /Meditate/);
    assert.match(text, /step 2 of 3/i);
    assert.doesNotMatch(text, /Pray/);
  }
});

test('Today moves finished rows to the bottom and offers the second CCNA', () => {
  let w = done(freshWorld(MON), 'jobs', MON);
  w = done(w, 'ccna', MON, { hour: 10 });
  const { root } = draw(renderToday, w, at(MON, 11));
  const labels = root.queryAll('.tile-group').map((g) => [g.queryAll('.tile-label')[0].textContent, g.classList.contains('is-done')]);
  assert.match(labels.at(-1)[0], /Apply for Jobs/);
  assert.equal(labels.at(-1)[1], true);
  assert.equal(root.queryAll('.tile-again')[0].textContent, 'Study again today for +15');
});

test('Open Tabs: three rows, the button first, the rest behind a count, no total', () => {
  const w = neglected();
  const { root, calls } = draw(renderOpenTabs, w, at(NEXT_MON, 9), { expanded: false });
  const rows = root.queryAll('.open-row');
  assert.equal(rows.length, 3);
  for (const row of rows) assert.equal(row.children[0].tagName, 'BUTTON');
  rows[0].children[0].click();
  assert.equal(calls[0][0], 'spendSkip');
  const { more, shown } = buildView(w, at(NEXT_MON, 9), cfg, extras).openTabs;
  assert.ok(shown[0].actualDeduction >= shown[1].actualDeduction);
  assert.match(root.textContent, new RegExp(`\\+ ${more.length} more`));

  const full = draw(renderOpenTabs, w, at(NEXT_MON, 9), { expanded: true }).root;
  assert.equal(full.queryAll('.open-row').length, 3 + more.length);

  const { owed } = buildView(w, at(NEXT_MON, 9), cfg, extras).history.balance;
  assert.doesNotMatch(full.textContent, new RegExp(String(owed)));
  const history = draw(renderHistory, w, at(NEXT_MON, 9)).root.textContent;
  assert.ok(history.includes(String(owed)), 'the total is stated on History');
});

test('Open Tabs with nothing open is one line', () => {
  const { root } = draw(renderOpenTabs, freshWorld(MON), at(MON, 9), { expanded: false });
  assert.equal(root.textContent, 'Nothing left open.');
});

test('Info is a quote and to-dos; the add button goes away at the limit', () => {
  let w = freshWorld(MON);
  const { root, calls } = draw(renderInfo, w, at(MON, 9));
  const { quote } = buildView(w, at(MON, 9), cfg, extras).info;
  assert.equal(root.queryAll('.quote-text')[0].textContent, quote.text);
  assert.match(root.queryAll('.quote-by')[0].textContent, new RegExp(quote.by.slice(0, 6)));
  root.queryAll('button').forEach((b) => b.click());
  assert.deepEqual(calls.map(([name]) => name), ['anotherQuote', 'editTodo']);

  for (let i = 0; i < 12; i += 1) w = saveCustomTask(w, { label: `t${i}`, points: 5 }, at(MON, 9, i), cfg).world;
  const fullTab = draw(renderInfo, w, at(MON, 10)).root;
  assert.equal(fullTab.queryAll('.todo').length, 12);
  assert.ok(!fullTab.textContent.includes('Add a to-do'));
});

test('a label that looks like markup is shown as text', () => {
  const label = '<img src=x onerror=alert(1)>';
  const w = saveCustomTask(freshWorld(MON), { label, points: 5 }, at(MON, 9), cfg).world;
  const { root } = draw(renderInfo, w, at(MON, 9));
  assert.equal(root.queryAll('.todo-label')[0].textContent, label);
  assert.equal(root.queryAll('IMG').length, 0);
});

test('Schedule renders the active block with its countdown', () => {
  const { root } = draw(renderSchedule, freshWorld(MON), at(MON, 11, 41));
  assert.match(root.textContent, /34 min left/);
});

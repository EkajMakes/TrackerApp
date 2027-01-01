/**
 * app.js — entry point. Boots, settles, renders, and routes taps to actions.
 *
 * This is the only place that reads the clock or touches the DOM shell. It
 * owns no rules: reads go through rollover.js (which settles first and hands
 * back a view model), and every write goes through an action there, so every
 * user path runs rollover before it does anything else.
 */

import { loadConfig } from './config.js';
import { appDateOf } from './time.js';
import { timerView } from './views.js';
import {
  completeTaskAction,
  exportTracker,
  loadView,
  openTracker,
  resetEverything,
  saveCustomTaskAction,
  spendSkipAction,
  startTimerAction,
  stopTimerAction,
  undoAction,
  viewOf,
} from './rollover.js';
import { buzz, celebrate, collapse, flyPoints, pop } from './ui/feel.js';
import { createFx } from './ui/fx.js';
import { renderHeader, renderHero, typeHero } from './ui/header.js';
import { renderNow, tickNow } from './ui/now.js';
import { renderToday } from './ui/today.js';
import { renderSchedule } from './ui/schedule.js';
import { renderOpenTabs } from './ui/openTabs.js';
import { renderInfo } from './ui/info.js';
import { renderHistory } from './ui/history.js';

const els = {
  boot: document.getElementById('boot'),
  app: document.getElementById('app'),
  scroll: document.getElementById('scroll'),
  hero: document.getElementById('hero'),
  header: document.getElementById('header'),
  tabs: document.getElementById('tabs'),
  sheet: document.getElementById('sheet'),
  sheetTitle: document.getElementById('sheet-title'),
  sheetBody: document.getElementById('sheet-body'),
  toast: document.getElementById('toast'),
  celebrate: document.getElementById('celebrate'),
  views: {
    now: document.getElementById('view-now'),
    today: document.getElementById('view-today'),
    schedule: document.getElementById('view-schedule'),
    info: document.getElementById('view-info'),
    history: document.getElementById('view-history'),
    open: document.getElementById('view-open'),
  },
};

let cfg = null;
let db = null;
let fx = null;
let scheduleData = null;
let quotes = null;
let quotePeek = null;
let meta = { resetsUsed: 0 };
let scheduleOffset = 0;
let openTabsExpanded = false;
let runningSince = null;
let busy = false;
let tab = 'now';
let greeting = null;
let toastTimer = null;

const now = () => Date.now();

/* ---------------- chrome ---------------- */

function toast(message, bad = false) {
  els.toast.textContent = message;
  els.toast.classList.toggle('bad', bad);
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2600);
}

function closeSheet() {
  els.sheet.hidden = true;
  els.sheetBody.replaceChildren();
  window.scrollTo(0, 0); // iOS leaves the page pushed up after the keyboard closes
}

/** Ask for a number (the weigh-in). Resolves to a value or null. */
function askValue(task) {
  return new Promise((resolve) => {
    const label = task.step?.label ?? task.label;
    els.sheetTitle.textContent = task.unit ? `${label} (${task.unit})` : label;
    const input = document.createElement('input');
    input.type = 'number';
    input.inputMode = 'decimal';
    input.step = 'any';
    const save = document.createElement('button');
    save.className = 'btn';
    save.type = 'button';
    save.textContent = 'Save';
    const submit = () => {
      const value = Number.parseFloat(input.value);
      if (!Number.isFinite(value)) return toast('Enter a number', true);
      closeSheet();
      resolve(value);
    };
    save.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    els.sheetBody.replaceChildren(input, save);
    els.sheet.hidden = false;
    els.sheet._cancel = () => resolve(null);
    input.focus();
  });
}

/** Pick one of { label, sub, value }. Resolves to the value, or null. */
function askChoice(title, choices) {
  return new Promise((resolve) => {
    els.sheetTitle.textContent = title;
    const options = choices.map(({ label, sub, value }) => {
      const btn = document.createElement('button');
      btn.className = 'pool-opt';
      btn.type = 'button';
      btn.textContent = label;
      if (sub) {
        const small = document.createElement('small');
        small.textContent = sub;
        btn.append(small);
      }
      btn.addEventListener('click', () => { closeSheet(); resolve(value); });
      return btn;
    });
    els.sheetBody.replaceChildren(...options);
    els.sheet.hidden = false;
    els.sheet._cancel = () => resolve(null);
  });
}

/** Write or edit a to-do. Resolves to { label, points, note } or null. */
function askTodo(todo, limits, isNew) {
  return new Promise((resolve) => {
    els.sheetTitle.textContent = isNew ? 'New to-do' : 'Edit to-do';
    const field = (label, attributes) => {
      const wrap = document.createElement('label');
      wrap.className = 'field';
      const input = Object.assign(document.createElement('input'), attributes);
      wrap.append(label, input);
      return { wrap, input };
    };
    const label = field('What is it?', { type: 'text', maxLength: 80, value: todo?.label ?? '' });
    const points = field(`Points, ${limits.minPoints} to ${limits.maxPoints}`, {
      type: 'number', inputMode: 'numeric', min: limits.minPoints, max: limits.maxPoints, value: todo?.points ?? '',
    });
    const note = field('Note (optional)', { type: 'text', maxLength: 200, value: todo?.note ?? '' });
    const save = document.createElement('button');
    save.className = 'btn';
    save.type = 'button';
    save.textContent = 'Save';
    save.addEventListener('click', () => resolve({
      label: label.input.value, points: Number(points.input.value), note: note.input.value,
    }));
    els.sheetBody.replaceChildren(label.wrap, points.wrap, note.wrap, save);
    els.sheet.hidden = false;
    els.sheet._cancel = () => resolve(null);
    label.input.focus();
  });
}

/**
 * The reset confirmation.
 *
 * Gate one is the export, and it must COMPLETE — the typing field does not
 * appear until the download has actually been written, because "I meant to
 * back up first" is the regret this whole flow exists to prevent. Gate two is
 * typing RESET exactly; nothing matches it by accident.
 */
function confirmReset(summary) {
  return new Promise((resolve) => {
    els.sheetTitle.textContent = 'Reset the tracker?';

    const facts = document.createElement('div');
    facts.className = 'reset-facts';
    for (const [value, label] of [
      [`${summary.live}`, `completion${summary.live === 1 ? '' : 's'}`],
      [`${summary.failures}`, `failure${summary.failures === 1 ? '' : 's'}`],
      [`${summary.balance}`, 'points'],
      [`${summary.streak}`, 'day streak'],
    ]) {
      const cell = document.createElement('div');
      cell.className = 'reset-fact';
      const v = document.createElement('span');
      v.className = 'reset-fact-v';
      v.textContent = value;
      const k = document.createElement('span');
      k.className = 'reset-fact-k';
      k.textContent = label;
      cell.append(v, k);
      facts.append(cell);
    }

    const range = document.createElement('p');
    range.className = 'prose';
    range.textContent = summary.through
      ? `Recorded ${summary.since} to ${summary.through}.`
      : 'There is nothing recorded yet.';

    const step = document.createElement('p');
    step.className = 'reset-step';
    step.textContent = 'Step 1 of 2 — export a backup';

    const backup = document.createElement('button');
    backup.className = 'btn';
    backup.type = 'button';
    backup.textContent = 'Export a backup';

    const typed = document.createElement('div');
    typed.className = 'reset-typed';
    typed.hidden = true;
    const prompt = document.createElement('p');
    prompt.className = 'prose';
    prompt.textContent = 'Type RESET to confirm. This cannot be undone.';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'reset-input';
    input.autocapitalize = 'characters';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = 'RESET';
    const erase = document.createElement('button');
    erase.className = 'btn btn-danger';
    erase.type = 'button';
    erase.textContent = 'Erase everything';
    erase.disabled = true;
    input.addEventListener('input', () => {
      erase.disabled = input.value.trim() !== 'RESET';
    });
    erase.addEventListener('click', () => {
      if (input.value.trim() !== 'RESET') return;
      closeSheet();
      resolve(true);
    });
    typed.append(prompt, input, erase);

    backup.addEventListener('click', async () => {
      backup.disabled = true;
      backup.textContent = 'Exporting…';
      let saved = false;
      try {
        saved = await actions.exportData();
      } catch (err) {
        toast(`Export failed: ${err.message}`, true);
      }
      if (!saved) {
        // No backup, no wipe. The gate stays shut.
        backup.disabled = false;
        backup.textContent = 'Export a backup';
        return;
      }
      backup.textContent = '✓ Backup exported';
      step.textContent = 'Step 2 of 2 — confirm';
      typed.hidden = false;
      input.focus();
    });

    els.sheetBody.replaceChildren(facts, range, step, backup, typed);
    els.sheet.hidden = false;
    els.sheet._cancel = () => resolve(false);
  });
}

/* ---------------- rendering ---------------- */

function paintHeader(view) {
  const heroTab = tab === 'now' || tab === 'today';
  renderHero(els.hero, view.header, { small: !heroTab, greeting: tab === 'now' ? greeting : null });
  renderHeader(els.header, view.header, { bare: tab === 'now' });
  runningSince = view.nowCard.startedAt;
  fx.set(
    { fx: view.header.fx, color: view.header.tierColor, multiplier: view.header.multiplier },
    { running: tab === 'now' && runningSince !== null },
  );
}

function paint(view) {
  paintHeader(view);
  if (tab === 'now') renderNow(els.views.now, view, actions);
  if (tab === 'today') renderToday(els.views.today, view, actions);
  if (tab === 'schedule') renderSchedule(els.views.schedule, view, actions);
  if (tab === 'info') renderInfo(els.views.info, view, actions);
  if (tab === 'history') renderHistory(els.views.history, view, actions);
  if (tab === 'open') renderOpenTabs(els.views.open, view, actions, { expanded: openTabsExpanded });
}

const extras = () => ({ schedule: scheduleData, scheduleOffset, meta, quotes, quotePeek });

/** Settle and repaint. Called on boot, on tab switch, and after every action. */
async function refresh() {
  const { view } = await loadView(db, cfg, now(), extras());
  paint(view);
  return view;
}

/** The next one in the list, so every greeting is seen before any repeats. */
function nextGreeting(list) {
  if (!list?.length) return null;
  let opens = 0;
  try {
    opens = Number(localStorage.getItem('opens')) || 0;
    localStorage.setItem('opens', opens + 1);
  } catch { /* storage blocked: the first greeting will do */ }
  return list[opens % list.length];
}

/** The app was just opened, or came back from the background. */
async function greet() {
  greeting = nextGreeting(cfg.greetings);
  await refresh();
  typeHero(els.hero);
}

/**
 * Time moves on every tab — the transition line, the active block, the card —
 * so the view is re-evaluated every 30 seconds while visible. The elapsed clock
 * moves every second, and touches only its own text.
 */
function startClocks() {
  setInterval(() => {
    if (document.visibilityState === 'visible' && !busy) refresh();
  }, 30000);
  setInterval(() => {
    if (tab === 'now' && runningSince !== null) tickNow(els.views.now, timerView(runningSince, now()));
  }, 1000);
}

function selectTab(name) {
  // Browsing other days is a detour, not a destination: the tab always
  // reopens on today.
  if (name === 'schedule' && tab !== 'schedule') scheduleOffset = 0;
  if (name !== tab) els.scroll.scrollTop = 0;
  openTabsExpanded = false;
  tab = name;
  for (const [key, node] of Object.entries(els.views)) node.hidden = key !== name;
  for (const btn of els.tabs.querySelectorAll('.tab')) {
    btn.classList.toggle('is-active', btn.dataset.tab === name);
  }
  refresh();
}

/* ---------------- actions ---------------- */

const actions = {
  /**
   * `source` is the element that was tapped. The completion is recorded first
   * and animated second, so no animation can lose one; `busy` keeps a second tap
   * during the animation from recording it twice.
   */
  async complete(task, source) {
    if (busy) return;
    busy = true;
    try {
      const entry = { taskId: task.id, stepId: task.step?.id ?? null };
      if (task.needsValue) {
        entry.value = await askValue(task);
        if (entry.value === null) return;
      } else if (task.pool) {
        entry.poolLabel = await askChoice(task.label, task.pool.map((label) => ({ label, value: label })));
        if (entry.poolLabel === null) return;
      }

      const res = await completeTaskAction(db, cfg, now(), entry);
      const view = viewOf(res.world, cfg, now(), extras());
      if (!res.ok) {
        toast({
          'daily-cap': 'Daily cap reached for that one',
          'already-done': 'Already done',
          'not-the-current-step': 'That step is already done',
        }[res.reason] ?? `Not recorded: ${res.reason}`, true);
        return void paint(view);
      }

      const points = res.completion.pointsAwarded;
      const name = task.step?.label ?? task.label;
      toast(points === null ? `${name} recorded — settles tonight` : `${name} · ${points > 0 ? `+${points}` : '0'} pts`);
      buzz(12);
      paintHeader(view); // starts the counter rolling while the row folds
      if (points > 0) flyPoints(source, els.header.querySelector('.hdr-balance') ?? els.hero, `+${points}`);
      if (res.milestones.some((m) => m.kind === 'tier-up' || m.kind === 'first-top-tier')) fx.ignite();
      celebrate(els.celebrate, res.milestones, view.header.tierColor);

      const row = [...view.today.tasks, ...view.today.custom].find((t) => t.id === task.id);
      await (tab === 'now' || row?.settled ? collapse(source) : pop(source));
      paint(view);
    } finally {
      busy = false;
    }
  },

  async startTimer(task) {
    const res = await startTimerAction(db, cfg, now(), task.id);
    paint(viewOf(res.world, cfg, now(), extras()));
  },

  /** Costs nothing and says nothing. */
  async stopTimer() {
    const res = await stopTimerAction(db, cfg, now());
    paint(viewOf(res.world, cfg, now(), extras()));
  },

  /** Out of order, or up late: pick anything and its clock starts. */
  async switchTask(others) {
    const task = await askChoice('Switch to', others.map((t) => ({ label: t.label, sub: t.step?.label, value: t })));
    if (task) await actions.startTimer(task);
  },

  expandOpenTabs() {
    openTabsExpanded = true;
    refresh();
  },

  anotherQuote() {
    const appDate = appDateOf(now(), cfg);
    quotePeek = { appDate, steps: (quotePeek?.appDate === appDate ? quotePeek.steps : 0) + 1 };
    refresh();
  },

  /** Keeps the sheet open on a bad value, so nothing typed is lost. */
  async editTodo(todo) {
    const limits = cfg.customTasks;
    for (let draft = todo; ;) {
      const entry = await askTodo(draft, limits, !todo);
      if (!entry) return;
      const res = await saveCustomTaskAction(db, cfg, now(), { ...entry, id: todo?.id ?? null });
      if (res.ok) {
        closeSheet();
        return void paint(viewOf(res.world, cfg, now(), extras()));
      }
      toast({
        'needs-a-label': 'Give it a name',
        'points-out-of-range': `Points must be a whole number from ${limits.minPoints} to ${limits.maxPoints}`,
        'max-active': `${limits.maxActive} to-dos are already open. Finish one first.`,
      }[res.reason] ?? `Not saved: ${res.reason}`, true);
      draft = entry;
    }
  },

  scheduleStep(delta) {
    scheduleOffset = delta === 0 ? 0 : scheduleOffset + delta;
    refresh();
  },

  async undo(undoable) {
    const res = await undoAction(db, cfg, now(), undoable.id);
    if (!res.ok) {
      const why = {
        'no-undos-left': 'No undos left today',
        'day-closed': 'That day has already settled',
        'already-voided': 'Already undone',
      }[res.reason] ?? `Cannot undo: ${res.reason}`;
      toast(why, true);
      return void paint(viewOf(res.world, cfg, now(), extras()));
    }
    toast(res.refunded > 0
      ? `${undoable.label} undone · −${res.refunded}`
      : `${undoable.label} undone`);
    paint(viewOf(res.world, cfg, now(), extras()));
  },

  async spendSkip(group) {
    const [failureId] = group.ids; // rows in a group are interchangeable
    const res = await spendSkipAction(db, cfg, now(), failureId);
    if (!res.ok) {
      toast(res.reason === 'no-skips' ? 'No skips available' : `Cannot redeem: ${res.reason}`, true);
      return void paint(viewOf(res.world, cfg, now(), extras()));
    }
    toast(`Closed · +${res.refunded}`);
    paint(viewOf(res.world, cfg, now(), extras()));
  },

  /**
   * The reset — the one named exception to never-delete. The count of them lives
   * in the `meta` store, which survives the wipe.
   */
  async resetAll(summary) {
    if (summary.resetsRemaining <= 0) {
      toast('No resets left', true);
      return;
    }
    if (!(await confirmReset(summary))) return;

    const res = await resetEverything(indexedDB, cfg, now(), { db });
    if (!res.ok) {
      toast(res.reason === 'no-resets-left' ? 'No resets left' : `Reset failed: ${res.reason}`, true);
      meta = res.meta ?? meta;
      return void refresh();
    }

    db = res.db;
    meta = res.meta;
    selectTab('now');
    toast('Everything erased — starting fresh');
  },

  /**
   * Write the export out.
   *
   * Resolves true when a file was genuinely produced, false when the user
   * backed out of the share sheet. That distinction matters: the reset gate
   * must only open on a real backup, and a cancelled share is a decision, not
   * a failure.
   *
   * iOS gets the share sheet; everything else gets a download. A share that
   * fails for any reason OTHER than the user cancelling falls through to the
   * download rather than leaving the user with no way to back up — which
   * would make the reset unreachable.
   */
  async exportData() {
    const dump = await exportTracker(db, cfg, now());
    const blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
    const name = `tracker-export-${new Date(now()).toISOString().slice(0, 10)}.json`;

    if (navigator.share && navigator.canShare?.({ files: [new File([blob], name)] })) {
      try {
        await navigator.share({
          files: [new File([blob], name, { type: 'application/json' })],
          title: 'Tracker export',
        });
        toast('Export shared');
        return true;
      } catch (err) {
        if (err.name === 'AbortError') {
          toast('Export cancelled', true);
          return false;
        }
        // Share is unavailable for some other reason; the download still works.
      }
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
    toast('Export written');
    return true;
  },
};

/* ---------------- boot ---------------- */

/**
 * schedule.json and quotes.json get the same treatment as config.json: fetched
 * at runtime, network-first in the service worker, nothing hardcoded.
 */
async function loadJson(url) {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (res.ok) return await res.json();
  } catch (err) {
    // Offline before it was ever cached, or a typo in a hand-edited file.
    console.warn(`${url} not loaded:`, err.message);
  }
  return null;
}

async function boot() {
  cfg = await loadConfig((...args) => fetch(...args));
  [scheduleData, quotes] = await Promise.all([loadJson('./schedule.json'), loadJson('./quotes.json')]);
  const opened = await openTracker(indexedDB, cfg, now());
  db = opened.db;
  meta = opened.meta ?? meta;

  fx = createFx(document.getElementById('fx'), {
    onLive: (live) => els.hero.classList.toggle('is-live', live),
  });

  els.tabs.addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (btn) selectTab(btn.dataset.tab);
  });
  els.sheet.addEventListener('click', (e) => {
    if (e.target.hasAttribute('data-close')) {
      els.sheet._cancel?.();
      closeSheet();
    }
  });
  // Reopening after the app was backgrounded settles any elapsed boundary —
  // and re-dates the Schedule tab, whose "now" moved while we were away.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !busy) greet();
  });
  window.addEventListener('focus', () => { if (!busy) refresh(); });
  startClocks();

  // Shown before the first paint, so the canvas has a size to draw into.
  els.boot.hidden = true;
  els.app.hidden = false;
  await greet();

  // Registered last, so a service-worker problem can never block the app.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./service-worker.js').catch((err) => {
      console.warn('service worker not registered:', err.message);
    });
  }
}

boot().catch((err) => {
  els.boot.hidden = false;
  els.app.hidden = true;
  els.boot.className = 'boot error';
  els.boot.textContent = `${err.name ?? 'Error'}\n\n${err.message}`;
  console.error(err);
});

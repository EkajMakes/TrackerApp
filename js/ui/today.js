/**
 * ui/today.js — the full list for the current weekday.
 *
 * Renders `view.today`; computes nothing. Every number, label, gate state and
 * progress figure arrives already derived.
 */

import { clear, el, empty, signed } from './dom.js';

function progressLine(task) {
  if (!task.progress) return null;
  const { done, target, scope } = task.progress;
  if (scope === 'steps') return null; // the current step says it better
  const noun = scope === 'week' ? 'this week' : scope === 'cap' ? 'today (cap)' : 'today';
  const left = target - done;
  // How many are LEFT reads faster than a fraction when you are mid-set.
  if (left > 0 && scope !== 'cap') return `${done}/${target} ${noun} · ${left} to go`;
  return `${done}/${target} ${noun}`;
}

function tile(task, actions) {
  const node = el('button', 'tile');
  node.type = 'button';
  if (task.met || task.settled) node.classList.add('is-met');
  if (task.locked) node.classList.add('is-locked');

  const main = el('div', 'tile-main');
  const label = el('div', 'tile-label');
  label.append(el('span', null, task.label));
  if (task.flag) label.append(el('span', 'badge flag', task.flag));
  if (task.anchor) label.append(el('span', 'badge anchor', 'anchor'));
  if (task.locked) label.append(el('span', 'badge locked', 'locked'));
  main.append(label);

  const bits = [];
  if (task.step) {
    bits.push(`Step ${task.step.number} of ${task.step.count} · ${task.step.label}`);
    if (task.step.minutes) bits.push(`${task.step.minutes} min`);
  }
  const progress = progressLine(task);
  if (progress) bits.push(progress);
  if (task.note) bits.push(task.note);
  if (task.type === 'target' && task.targetBonus) bits.push(`+${task.targetBonus} at target`);
  if (task.overTarget) bits.push('target met — extra pays 0');
  if (task.capReached) bits.push('daily cap reached');
  if (task.locked) bits.push('settles at 0 until an anchor lands');
  if (bits.length) main.append(el('div', 'tile-meta', bits.join(' · ')));
  if (task.studyAgain) main.append(el('div', 'tile-again', task.studyAgain));

  if (task.progress && task.progress.scope !== 'cap') {
    const bar = el('div', 'bar');
    if (task.met) bar.classList.add('is-met');
    const fill = el('i');
    fill.style.width = `${Math.min(100, (task.progress.done / task.progress.target) * 100)}%`;
    bar.append(fill);
    main.append(bar);
  }

  const pts = el('div', 'tile-pts', task.disabled ? '✓' : signed(task.awardNow));
  if (task.awardNow === 0) pts.classList.add('is-zero');

  node.append(main, pts);
  // Locked bonus tiles stay TAPPABLE — the completion is still recorded.
  node.disabled = task.disabled;
  return node;
}

/** Undo control: only present while the undo is genuinely available. */
function undoRow(task, undosRemaining, actions) {
  const row = el('div', 'undo-row');
  const btn = el('button', 'undo-btn');
  btn.type = 'button';
  btn.append(el('span', 'undo-icon', '↩'));
  btn.append(el('span', null, `undo · ${undosRemaining} left`));
  btn.addEventListener('click', () => actions.undo(task.undoable));
  row.append(btn);
  return row;
}

export function renderToday(root, view, actions) {
  clear(root);
  const { today } = view;

  const section = (heading, tasks, className = '') => {
    if (!tasks.length) return;
    root.append(el('h2', 'sec', heading));
    for (const task of tasks) {
      const group = el('div', `tile-group ${className}`);
      const node = tile(task, actions);
      // The whole group folds away, undo control included.
      node.addEventListener('click', () => actions.complete(task, group));
      group.append(node);
      // Once the day's allowance is spent the control disappears entirely
      // rather than sitting there disabled.
      if (task.undoable && today.undosRemaining > 0) {
        group.append(undoRow(task, today.undosRemaining, actions));
      }
      root.append(group);
    }
  };

  const open = today.tasks.filter((t) => !t.settled);
  const standing = open.filter((t) => t.type !== 'bonus');
  const day = `${today.weekdayLabel} · ${today.dateLabel}`;
  section(day, standing);
  if (!standing.length) {
    root.append(el('h2', 'sec', day), empty('Everything on the standing list is done.'));
  }
  section('Your to-dos', today.custom.filter((t) => !t.settled));
  section(
    `Bonus · ${today.bonusHeadroom} of ${today.bonusWeeklyCap} pts left this week`,
    open.filter((t) => t.type === 'bonus'),
  );
  section('Done today', [...today.tasks, ...today.custom].filter((t) => t.settled), 'is-done');
}

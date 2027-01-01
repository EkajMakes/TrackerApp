/**
 * ui/now.js — one card and nothing else.
 *
 * Renders `view.nowCard`, which now.js picked. No list, no remaining count, no
 * points: the value of this screen is that there is exactly one thing on it.
 */

import { clear, el } from './dom.js';

const button = (className, text, onClick) => {
  const node = el('button', className, text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
};

export function renderNow(root, view, actions) {
  clear(root);
  const { nowCard: now, header } = view;
  const card = el('div', `now-card is-${now.kind}`);
  if (now.color) card.style.setProperty('--cat', now.color);
  card.append(el('div', 'now-kicker', now.kicker));

  if (now.kind === 'done') {
    card.append(el('div', 'now-title', now.title));
    card.append(el('div', 'now-streak', `${header.streak}-day streak · ${header.tierName}`));
  } else {
    const { task } = now;
    // A sequence shows its current step and keeps the rest to itself.
    card.append(el('div', 'now-title', task.step ? task.step.label : now.title));
    if (task.step) {
      card.append(el('div', 'now-step', `${task.label} · step ${task.step.number} of ${task.step.count}`
        + (task.step.minutes ? ` · ${task.step.minutes} min` : '')));
    } else if (now.blockLabel) {
      card.append(el('div', 'now-step', now.blockLabel));
    }
    const time = [now.timeRange, now.remainingLabel].filter(Boolean).join(' · ');
    if (time) card.append(el('div', 'now-time', time));

    if (now.kind === 'running') {
      card.append(el('div', 'now-elapsed', now.timer.elapsed));
      const quiet = el('div', 'now-quiet', '5 minutes in — you can stop here');
      // Visibility, not display: the Done button must not move under a thumb.
      quiet.classList.toggle('is-waiting', !now.timer.canStop);
      card.append(quiet);
      card.append(button('btn now-go', 'Done', () => actions.complete(task, card)));
    } else {
      card.append(button('btn now-go', 'Start', () => actions.startTimer(task)));
    }
  }
  root.append(card);

  const row = el('div', `now-actions is-${now.kind}`);
  if (now.kind === 'running') row.append(button('now-link', 'Stop', () => actions.stopTimer()));
  if (now.others.length) {
    const change = button('now-switch', null, () => actions.switchTask(now.others));
    const icon = el('img');
    icon.src = './icons/switch.svg';
    icon.alt = '';
    change.append(icon, el('span', null, 'Switch'));
    row.append(change);
  }
  root.append(row);
  if (header.graceNotice) root.append(el('p', 'now-grace', header.graceNotice));
}

/** Once a second, while a timer runs: move the clock and leave the rest alone. */
export function tickNow(root, timer) {
  const clock = root.querySelector('.now-elapsed');
  if (!clock) return;
  clock.textContent = timer.elapsed;
  root.querySelector('.now-quiet').classList.toggle('is-waiting', !timer.canStop);
}

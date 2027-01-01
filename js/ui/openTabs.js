/**
 * ui/openTabs.js — things left undone, not verdicts.
 *
 * At most three rows, the most valuable redemption first, each leading with the
 * button that closes it. Nothing here is red, and nothing here adds them up:
 * the total is stated once, on History.
 */

import { clear, el, empty } from './dom.js';

function tabRow(group, skipsAvailable, actions) {
  const row = el('div', 'open-row');
  const btn = el('button', 'btn btn-sm', `Redeem +${group.actualDeduction}`);
  btn.type = 'button';
  btn.disabled = skipsAvailable < 1;
  btn.addEventListener('click', () => actions.spendSkip(group));
  row.append(btn, el('div', 'open-label', group.count > 1 ? `${group.label} ×${group.count}` : group.label));
  return row;
}

export function renderOpenTabs(root, view, actions, { expanded }) {
  clear(root);
  const { shown, more, skipsAvailable, skipsPerWeek, refreshDay } = view.openTabs;

  if (!shown.length) {
    root.append(empty('Nothing left open.'));
    return;
  }

  root.append(el('h2', 'sec', `Open tabs · ${skipsAvailable} skip${skipsAvailable === 1 ? '' : 's'} available`));
  if (!skipsAvailable) root.append(el('p', 'prose', `Out of skips. ${skipsPerWeek} more on ${refreshDay}.`));
  for (const group of expanded ? [...shown, ...more] : shown) {
    root.append(tabRow(group, skipsAvailable, actions));
  }
  if (more.length && !expanded) {
    const btn = el('button', 'now-link', `+ ${more.length} more`);
    btn.type = 'button';
    btn.addEventListener('click', () => actions.expandOpenTabs());
    root.append(btn);
  }
}

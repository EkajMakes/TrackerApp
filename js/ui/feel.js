/**
 * ui/feel.js — what finishing something feels like. Presentation only.
 *
 * Everything here is fired by app.js after a completion has been recorded, so
 * no animation can delay or lose one. Nothing fires on open, scroll or time.
 */

import { clear, el } from './dom.js';

export const COLLAPSE_MS = 300;
const ROLL_MS = 360;

export const still = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;

/** Feature-checked: iOS Safari has no Vibration API and simply does nothing. */
export function buzz(pattern) {
  globalThis.navigator?.vibrate?.(pattern);
}

/** The row folds away. Resolves when it is gone, or at once if motion is off. */
export async function collapse(row) {
  if (!row?.isConnected || still()) return;
  row.style.overflow = 'hidden';
  await row.animate(
    [
      { height: `${row.offsetHeight}px`, opacity: 1, transform: 'scale(1)' },
      { opacity: 0.9, transform: 'scale(1.02)', offset: 0.25 },
      { height: '0px', opacity: 0, transform: 'scale(0.94)', marginBottom: '0px' },
    ],
    { duration: COLLAPSE_MS, easing: 'cubic-bezier(0.3, 0, 0.2, 1)', fill: 'forwards' },
  ).finished.catch(() => {});
}

/** A row that stays put because there is more to do gets a pop instead. */
export async function pop(row) {
  if (!row?.isConnected || still()) return;
  await row.animate(
    [{ transform: 'scale(1)' }, { transform: 'scale(1.03)' }, { transform: 'scale(1)' }],
    { duration: 220, easing: 'ease-out' },
  ).finished.catch(() => {});
}

/** Points leave the row and land on the counter (or the tier, where no counter is shown). */
export function flyPoints(from, to, text) {
  if (!from?.isConnected || !to || still()) return;
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  const chip = el('span', 'fly', text);
  chip.style.left = `${a.right - 70}px`;
  chip.style.top = `${a.top + a.height / 2 - 14}px`;
  document.body.append(chip);
  const dx = b.left + b.width / 2 - (a.right - 50);
  const dy = b.top + b.height / 2 - (a.top + a.height / 2);
  chip.animate(
    [
      { transform: 'translate(0, 0) scale(1)', opacity: 1 },
      { transform: `translate(${dx}px, ${dy}px) scale(0.6)`, opacity: 0.2 },
    ],
    { duration: ROLL_MS, easing: 'cubic-bezier(0.4, 0, 0.6, 1)' },
  ).finished.catch(() => {}).then(() => chip.remove());
}

/**
 * A counter that rolls to its new value. The node outlives repaints, so a
 * render halfway through a roll does not cut it short.
 */
export function createCounter(node) {
  let shown = null;
  let raf = 0;
  return {
    node,
    set(value, { animate = true } = {}) {
      if (value === shown) return;
      const from = shown;
      shown = value;
      cancelAnimationFrame(raf);
      if (from === null || !animate || still()) {
        node.textContent = value;
        return;
      }
      const begin = performance.now();
      const step = (t) => {
        const p = Math.min(1, Math.max(0, (t - begin) / ROLL_MS));
        node.textContent = Math.round(from + (value - from) * (1 - (1 - p) ** 3));
        if (p < 1) raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    },
  };
}

const WORDS = {
  'first-top-tier': (m) => [`${m.label}`, 'For the first time. Top of the ladder.'],
  'tier-up': (m) => [m.label, 'New tier'],
  'streak-record': (m) => [`${m.days} days`, 'Longest streak yet'],
  'best-week': (m) => [`+${m.net}`, 'Best week yet'],
  quota: (m) => [`${m.target}/${m.target}`, `${m.label} done for the week`],
};

let hideTimer = null;

/** One banner, once, however many things happened in the same tap. */
export function celebrate(root, milestones, color) {
  if (!milestones.length) return;
  clear(root);
  root.style.setProperty('--tier', color);
  for (const milestone of milestones) {
    const [head, sub] = WORDS[milestone.kind](milestone);
    root.append(el('div', 'cel-head', head), el('div', 'cel-sub', sub));
  }
  root.hidden = false;
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { root.hidden = true; }, 2200);
  buzz([20, 40, 30]);
}

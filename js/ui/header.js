/**
 * ui/header.js — the tier hero, and the pinned strip under it.
 *
 * The hero's nodes live in index.html and are only ever updated, because the
 * canvas behind the tier must survive a repaint.
 */

import { clear, el } from './dom.js';
import { createCounter, still } from './feel.js';

let counter = null;

const TYPE_MS = 55;
let heroKey = null;
let typing = 0;

/** The tier is the headline: the number that only moves when the streak does. */
export function renderHero(hero, header, { small, greeting }) {
  hero.classList.toggle('is-small', small);
  hero.dataset.fx = header.fx;
  hero.style.setProperty('--tier', header.tierColor ?? '#64748b');
  // Rebuilt only when the words change, so a repaint cannot cut the typing short.
  const key = JSON.stringify([header.tierName, header.multiplier, header.progress.text, greeting]);
  if (key === heroKey) return;
  heroKey = key;
  clearInterval(typing);
  const text = clear(hero.querySelector('.hero-text'));
  text.append(
    el('div', 'tier-name', header.tierName),
    el('div', 'tier-mult', `${header.multiplier.toFixed(2)}x`),
    el('div', 'tier-progress', header.progress.text),
  );
  if (greeting) text.append(el('div', 'greeting', greeting));
}

/** Type the tier name out, then the greeting under it. Called when the app is opened. */
export function typeHero(hero) {
  clearInterval(typing);
  if (still()) return;
  const lines = ['.tier-name', '.greeting']
    .map((selector) => hero.querySelector(selector))
    .filter(Boolean)
    .map((node) => ({ node, full: node.textContent }));
  const show = ({ node, full }, n) =>
    node.replaceChildren(el('span', 'tier-typed', full.slice(0, n)), el('span', 'tier-untyped', full.slice(n)));
  for (const line of lines) show(line, 0);
  let shown = 0;
  typing = setInterval(() => {
    const [line] = lines;
    shown += 1;
    if (shown <= line.full.length) return void show(line, shown);
    line.node.textContent = line.full;
    lines.shift();
    shown = 0;
    if (!lines.length) clearInterval(typing);
  }, TYPE_MS);
}

/** `bare` is the Now tab: one line about time, and no numbers about points. */
export function renderHeader(root, header, { bare }) {
  clear(root);
  counter ??= createCounter(el('span', 'hdr-balance'));
  counter.set(header.balance, { animate: !bare });

  if (!bare) {
    const row = el('div', 'hdr-row');
    counter.node.classList.toggle('is-negative', header.negative);
    row.append(counter.node, el('span', 'hdr-unit', 'points'));
    const { pending, locked, count } = header.pending;
    if (count > 0) {
      const tag = el('span', 'hdr-pending', `+${pending} ${locked ? 'locked' : 'pending'}`);
      tag.classList.toggle('is-locked', locked);
      row.append(tag);
    }
    root.append(row);

    const sub = el('div', 'hdr-sub');
    sub.append(el('span', 'hdr-streak', `${header.streak}-day streak`));
    sub.append(el('span', null, `${header.skipsAvailable} skip${header.skipsAvailable === 1 ? '' : 's'}`));
    sub.append(el('span', null, `${header.graceRemaining} grace day${header.graceRemaining === 1 ? '' : 's'}`));
    if (header.isRecordNow && header.streak > 0) {
      sub.append(el('span', 'hdr-record', 'record'));
    } else if (header.behindRecordBy > 0) {
      // The fact, and the record it fell short of. No scolding.
      sub.append(el('span', 'hdr-record-gap', `best ${header.recordStreak}`));
    }
    root.append(sub);
  }

  const line = el('div', 'transition', header.transition.text);
  if (header.transition.level) line.classList.add(`is-${header.transition.level}`);
  root.append(line);
}

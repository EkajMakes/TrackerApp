import test from 'node:test';
import assert from 'node:assert/strict';
import { createFx } from '../js/ui/fx.js';
import { cfg } from './helpers.js';

/** A hand-cranked window: frames only run when the test says so. */
function rig({ reducedMotion = false } = {}) {
  const calls = [];
  const queue = new Map();
  let clock = 0;
  let ids = 0;
  const gradient = { addColorStop() {} };
  const context = () => new Proxy({}, {
    get: (t, k) => t[k] ?? ((...args) => { calls.push(k); return /Gradient$/.test(k) ? gradient : args; }),
  });
  const listeners = {};
  const doc = {
    visibilityState: 'visible',
    createElement: () => { const g = context(); return { getContext: () => g }; },
    addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
  };
  const win = {
    devicePixelRatio: 2,
    performance: { now: () => clock },
    matchMedia: () => ({ matches: reducedMotion, addEventListener() {} }),
    requestAnimationFrame: (fn) => { ids += 1; queue.set(ids, fn); calls.push('raf'); return ids; },
    cancelAnimationFrame: (id) => queue.delete(id),
  };
  const ctx = context();
  const fx = createFx({ getContext: () => ctx, clientWidth: 375, clientHeight: 200 }, { win, doc });
  return {
    fx, doc, calls, queue,
    fire: (type) => listeners[type].forEach((fn) => fn()),
    /** Advance `ms`, running whatever frames are asked for along the way. */
    run(ms, step = 16) {
      for (const end = clock + ms; clock < end;) {
        clock += step;
        const due = [...queue];
        queue.clear();
        for (const [, fn] of due) fn(clock);
      }
    },
  };
}

const top = cfg.streak.tiers.at(-1);
const on = { visible: true, running: false };

test('reduced motion paints one still gradient and never starts a loop', () => {
  const r = rig({ reducedMotion: true });
  for (const tier of cfg.streak.tiers) r.fx.set(tier, { visible: true, running: true });
  r.fx.ignite();
  r.fire('pointerdown');
  assert.ok(!r.calls.includes('raf'), 'no frame was ever requested');
  assert.equal(r.fx.running, false);
  assert.ok(r.calls.includes('createLinearGradient'), 'but the tier still has its colour');
});

test('the loop stops when the document is hidden and resumes when it is back', () => {
  const r = rig();
  r.fx.set(top, on);
  r.run(500);
  assert.equal(r.fx.running, true);
  r.doc.visibilityState = 'hidden';
  r.fire('visibilitychange');
  assert.deepEqual([r.fx.running, r.queue.size], [false, 0]);
  r.doc.visibilityState = 'visible';
  r.fire('visibilitychange');
  assert.equal(r.fx.running, true);
});

test('a minute untouched stops it, unless a timer is running', () => {
  const r = rig();
  r.fx.set(top, on);
  r.run(61000);
  assert.equal(r.fx.running, false);
  r.fire('pointerdown');
  assert.equal(r.fx.running, true);
  r.fx.set(top, { visible: true, running: true });
  r.run(61000);
  assert.equal(r.fx.running, true);
});

test('off the hero tabs, and at the cold tier, nothing runs', () => {
  const r = rig();
  r.fx.set(top, on);
  r.fx.set(top, { visible: false, running: false });
  assert.equal(r.fx.running, false);
  r.fx.set(cfg.streak.tiers[0], on);
  assert.equal(r.fx.running, false);
});

test('a 120Hz screen draws at most 60 frames a second, and slow frames draw less', () => {
  const drawn = (r) => r.calls.filter((k) => k === 'clearRect').length;
  const fast = rig();
  fast.fx.set(top, on);
  fast.run(1000, 8);
  assert.ok(drawn(fast) <= 63, `${drawn(fast)} frames`);

  const perFrame = (step) => {
    const r = rig();
    r.fx.set(top, { visible: true, running: true });
    r.run(8000, step);
    r.calls.length = 0;
    r.run(2000, step);
    return r.calls.filter((k) => k === 'drawImage').length / drawn(r);
  };
  assert.ok(perFrame(50) < perFrame(16) * 0.6, 'particles are shed when frames are slow');
});

test('every fx name in config draws, and igniting on top of it does not throw', () => {
  for (const tier of cfg.streak.tiers.slice(1)) {
    const r = rig();
    r.fx.set(tier, on);
    r.fx.ignite();
    r.run(1500);
    assert.ok(r.calls.includes('drawImage'), tier.fx);
  }
});

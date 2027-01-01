/**
 * ui/fx.js — the particle layer behind the tier. One canvas, no library.
 *
 * Which treatment to draw and in what colour both come from config; the recipes
 * below only say how each named treatment looks. Battery beats spectacle: the
 * loop stops when the document is hidden, and after a minute of nobody touching
 * anything unless a timer is running. Under prefers-reduced-motion there is no
 * loop at all, only a gradient painted once.
 */

const IDLE_MS = 60000;
const FRAME_MS = 15;      // skips every other frame on a 120Hz screen
const SLOW_FRAME_MS = 24; // below ~42fps, draw less
const BURST_MS = 700;

/**
 * embers, flames: particles per second. rise: flame height as a fraction of the
 * canvas. size: flame sprite size likewise. glow: strength of the base light.
 */
const RECIPES = {
  none:    null,
  spark:   { embers: 2.5, flames: 0,   rise: 0,    size: 0,    glow: 0.10, speed: 0.6 },
  ember:   { embers: 9,   flames: 0,   rise: 0,    size: 0,    glow: 0.34, speed: 0.7 },
  flicker: { embers: 9,   flames: 34,  rise: 0.38, size: 0.26, glow: 0.36, speed: 0.9, clumps: 5 },
  flames:  { embers: 14,  flames: 80,  rise: 0.52, size: 0.34, glow: 0.42, speed: 1.0 },
  roar:    { embers: 20,  flames: 110, rise: 0.78, size: 0.40, glow: 0.50, speed: 1.15 },
  storm:   { embers: 48,  flames: 125, rise: 0.88, size: 0.42, glow: 0.58, speed: 1.3, swirl: 1 },
  raging:  { embers: 64,  flames: 165, rise: 1.15, size: 0.48, glow: 0.70, speed: 1.5, swirl: 0.7, core: true },
};

const rgb = (hex) => {
  const h = hex.length === 4 ? hex.replace(/[0-9a-f]/gi, '$&$&') : hex;
  return [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16));
};
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const css = (c, alpha = 1) => `rgba(${c.join(',')},${alpha})`;

/** Young, middle-aged and dying flame. The top tier burns violet at the core. */
function palette(color, recipe) {
  const base = rgb(color);
  return recipe.core
    ? [mix(base, [255, 255, 255], 0.55), base, [226, 74, 30]]
    : [mix(base, [255, 236, 170], 0.65), base, mix(base, [70, 8, 8], 0.6)];
}

export function createFx(canvas, { win = window, doc = document, onLive = () => {} } = {}) {
  const ctx = canvas.getContext('2d');
  const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
  const now = () => win.performance.now();

  let recipe = null;
  let color = '#000000';
  let multiplier = 1;
  let sprites = [];
  let key = '';
  let particles = [];
  let width = 0;
  let height = 0;
  let quality = 1;
  let average = 16;
  let raf = 0;
  let last = 0;
  let owed = { ember: 0, flame: 0 };
  let burstAt = -Infinity;
  let touchedAt = now();
  let onScreen = false;
  let timing = false;

  /* A soft disc per colour, drawn once. Gradients per particle would not hold 60fps. */
  function sprite(c) {
    const node = doc.createElement('canvas');
    node.width = 64;
    node.height = 64;
    const g = node.getContext('2d');
    const fill = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    fill.addColorStop(0, css(c, 0.9));
    fill.addColorStop(0.4, css(c, 0.4));
    fill.addColorStop(1, css(c, 0));
    g.fillStyle = fill;
    g.fillRect(0, 0, 64, 64);
    return node;
  }

  function measure() {
    const scale = Math.min(2, win.devicePixelRatio || 1);
    if (canvas.clientWidth === width && canvas.clientHeight === height) return;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = width * scale;
    canvas.height = height * scale;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
  }

  function spawn(kind) {
    const life = kind === 'flame' ? 0.5 + Math.random() * 0.5 : 1.6 + Math.random() * 1.8;
    const p = { kind, age: 0, life, seed: Math.random() * 7, x: Math.random() * width, y: height + 4, vx: 0 };
    if (kind === 'flame') {
      if (recipe.clumps) {
        // A few small separate fires, each guttering on its own clock.
        const clump = Math.floor(Math.random() * recipe.clumps);
        if (Math.sin(now() / 260 + clump * 2.4) < -0.35) return;
        p.x = ((clump + 0.5) / recipe.clumps) * width + (Math.random() - 0.5) * width * 0.07;
      }
      p.size = height * recipe.size * (0.6 + Math.random() * 0.6);
      p.vy = -(height * recipe.rise * (0.55 + Math.random() * 0.75)) / life;
      p.y = height + p.size * 0.2;
    } else {
      p.size = 3 + Math.random() * 5;
      p.vy = -(height * (0.3 + Math.random() * 0.5)) * recipe.speed / Math.sqrt(life);
      p.vx = (Math.random() - 0.5) * 14;
    }
    particles.push(p);
  }

  function draw(t, dt) {
    const s = dt / 1000;
    for (const [kind, rate] of [['ember', recipe.embers], ['flame', recipe.flames]]) {
      owed[kind] += rate * quality * s;
      for (; owed[kind] >= 1; owed[kind] -= 1) spawn(kind);
    }

    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'lighter';

    const burst = Math.max(0, 1 - (t - burstAt) / BURST_MS);
    // The top tier breathes, faster the higher the multiplier has climbed.
    const pulse = recipe.core ? 0.12 * Math.sin((t / 1000) * 2.2 * multiplier) : 0;
    ctx.globalAlpha = Math.min(1, recipe.glow + pulse + burst * 0.5);
    ctx.drawImage(sprites[1], -width * 0.2, height * (0.35 - burst * 0.3), width * 1.4, height * (1.3 + burst));

    particles = particles.filter((p) => {
      p.age += s;
      const a = p.age / p.life;
      if (a >= 1) return false;
      const sway = Math.sin(t / 300 + p.seed * 5);
      p.x += (p.vx + sway * (p.kind === 'flame' ? 12 : 9 + (recipe.swirl ?? 0) * 70)) * s;
      p.y += p.vy * s;
      const size = p.kind === 'flame' ? p.size * (1 - a * 0.75) : p.size * (1 - a * 0.5);
      // The top tier has enough flame on screen to add up to plain white.
      ctx.globalAlpha = p.kind === 'flame' ? (1 - a) * (recipe.core ? 0.3 : 0.5) : (1 - a) * 0.95;
      const shade = p.kind === 'ember' ? 0 : a < 0.28 ? 0 : a < 0.62 ? 1 : 2;
      // Flames are taller than they are wide.
      const tall = p.kind === 'flame' ? 1.7 : 1;
      ctx.drawImage(sprites[shade], p.x - size / 2, p.y - (size * tall) / 2, size, size * tall);
      return true;
    });
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  const mayRun = () =>
    onScreen && recipe !== null && !reduced.matches && doc.visibilityState !== 'hidden'
    && (timing || now() - touchedAt < IDLE_MS);

  function frame(t) {
    raf = 0;
    if (!mayRun()) return void halt();
    raf = win.requestAnimationFrame(frame);
    const dt = t - last;
    if (dt < FRAME_MS) return;
    last = t;
    average += (dt - average) * 0.05;
    // Shed quickly, recover slowly, so a weak phone settles instead of hunting.
    if (average > SLOW_FRAME_MS) quality = Math.max(0.25, quality * 0.97);
    else quality = Math.min(1, quality + 0.002);
    measure();
    draw(t, Math.min(dt, 50));
  }

  function halt() {
    if (raf) win.cancelAnimationFrame(raf);
    raf = 0;
    onLive(false);
  }

  function paintStill() {
    measure();
    ctx.clearRect(0, 0, width, height);
    if (!recipe) return;
    const fill = ctx.createLinearGradient(0, height, 0, 0);
    fill.addColorStop(0, css(rgb(color), 0.25 + recipe.glow * 0.7));
    fill.addColorStop(1, css(rgb(color), 0));
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, width, height);
  }

  /** Bring the loop in line with the world. Safe to call at any time. */
  function sync() {
    if (reduced.matches || !recipe) {
      halt();
      particles = [];
      if (onScreen) paintStill();
    } else if (!mayRun()) {
      halt();
    } else if (!raf) {
      last = now();
      average = 16;
      raf = win.requestAnimationFrame(frame);
      onLive(true);
    }
  }

  function touch() {
    touchedAt = now();
    if (!raf) sync();
  }

  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'hidden') halt();
    else touch();
  });
  reduced.addEventListener?.('change', sync);
  for (const type of ['pointerdown', 'scroll', 'keydown']) {
    doc.addEventListener(type, touch, { passive: true, capture: true });
  }

  return {
    /** `visible`: is the tier hero on this tab. `running`: is a timer going. */
    set(tier, { visible, running }) {
      onScreen = visible;
      timing = running;
      multiplier = tier.multiplier;
      if (key !== tier.fx + tier.color) {
        key = tier.fx + tier.color;
        color = tier.color;
        recipe = RECIPES[tier.fx] ?? null;
        sprites = recipe ? palette(color, recipe).map(sprite) : [];
        particles = [];
      }
      sync();
    },
    /** The one-shot tier-up burst, over in BURST_MS. */
    ignite() {
      touch();
      if (!raf) return;
      burstAt = now();
      for (let i = 0; i < 90 * quality; i += 1) {
        const angle = Math.PI * (1 + Math.random());
        const force = height * (1 + Math.random() * 2.4);
        particles.push({
          kind: 'ember', age: 0, life: 0.35 + Math.random() * 0.35, seed: Math.random() * 7,
          x: width / 2, y: height * 0.8, size: 6 + Math.random() * 10,
          vx: Math.cos(angle) * force, vy: Math.sin(angle) * force,
        });
      }
    },
    get running() { return raf !== 0; },
  };
}

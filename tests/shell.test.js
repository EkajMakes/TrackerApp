/** The offline shell is a hand-kept list; a file missing from it only fails in airplane mode. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { readJson } from './helpers.js';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const sw = read('service-worker.js');
const shell = [...sw.match(/const SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'\.\/([^']*)'/g)].map((m) => m[1]);

test('every module and stylesheet is precached, and nothing precached is missing', () => {
  const files = ['js', 'js/ui', 'css'].flatMap((dir) =>
    readdirSync(new URL(`${dir}/`, root)).filter((f) => /\.(js|css)$/.test(f)).map((f) => `${dir}/${f}`));
  for (const file of files) assert.ok(shell.includes(file), `${file} is not in SHELL`);
  for (const path of shell.filter(Boolean)) {
    assert.ok(existsSync(new URL(path.split('?')[0], root)), `${path} does not exist`);
  }
});

test('the authored JSON is network-first', () => {
  for (const name of ['config.json', 'schedule.json', 'quotes.json']) {
    assert.ok(sw.includes(`'${name}'`));
    assert.ok(!shell.includes(name), `${name} must not be cache-first`);
  }
});

test('icons carry the new version everywhere, and the manifest matches them', () => {
  const html = read('index.html');
  const manifest = readJson('manifest.json');
  assert.match(html, /apple-touch-icon\.png\?v=3/);
  for (const icon of manifest.icons) assert.match(icon.src, /\?v=3$/);
  assert.equal(manifest.background_color, '#4c3a63');
  assert.equal(manifest.theme_color, '#4c3a63');
  assert.match(html, /theme-color" content="#4c3a63"/);
});

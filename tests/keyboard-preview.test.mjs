// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { serve } from './server.mjs';

const web = fileURLToPath(new URL('../web', import.meta.url));
let server;
let browser;

before(async () => {
  server = await serve(web);
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function open(viewport = { width: 1280, height: 1000 }, options = {}) {
  const page = await browser.newPage({ viewport, ...options });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${server.url}/keyboard-preview.html`);
  await page.locator('#playground .key').first().waitFor();
  return { page, errors };
}

async function setWidth(page, value) {
  await page.locator('#width').evaluate((input, next) => {
    input.value = String(next);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
}

async function labels(page, selector) {
  return page.locator(selector).evaluateAll((elements) => elements.map((label) => ({
    note: Number(label.closest('[data-note]').dataset.note),
    text: label.textContent,
  })));
}

async function shortcutNotes(page, selector) {
  return page.locator(`${selector} kbd:not([hidden])`).evaluateAll((elements) => elements
    .filter((shortcut) => shortcut.textContent)
    .map((shortcut) => Number(shortcut.closest('[data-note]').dataset.note)));
}

const CENTERED_SHORTCUTS = Array.from({ length: 25 }, (_, i) => i + 48);

test('the opt-in breakpoint centers shortcuts and switches from 25 to 49 keys at 481px', async () => {
  const { page, errors } = await open();
  await setWidth(page, 480);
  assert.equal(await page.locator('#playground .key').count(), 25);
  assert.deepEqual(await shortcutNotes(page, '#playground'), CENTERED_SHORTCUTS);
  assert.match(await page.locator('#range-summary').textContent(), /shortcuts 48–72 · 2-octave minimum/);
  await setWidth(page, 481);
  assert.equal(await page.locator('#playground .key').count(), 49);
  assert.deepEqual(await shortcutNotes(page, '#playground'), CENTERED_SHORTCUTS);
  const notes = await page.locator('#playground .key').evaluateAll((keys) =>
    keys.map((key) => Number(key.dataset.note)));
  assert.equal(notes.filter((note) => note < 48).length, 12);
  assert.equal(notes.filter((note) => note > 72).length, 12);
  assert.match(await page.locator('#range-summary').textContent(), /shortcuts 48–72 · 4-octave minimum/);
  assert.equal(await page.locator('#width-value').textContent(), '481px maximum · 481px actual');
  assert.deepEqual(errors, []);
  await page.close();
});

test('label refreshes add and remove C/E/F/B numbers without redrawing', async () => {
  const { page, errors } = await open();
  await page.locator('#playground').evaluate((host) => {
    const root = host.shadowRoot;
    window.originalKey = root.querySelector('.key');
    window.originalScroll = root.querySelector('.keyboard').scrollLeft;
  });
  const names = await labels(page, '#playground .octave');
  assert.ok(names.length > 0 && names.every(({ note }) => note % 12 === 0));

  await page.locator('#playground .gear').click();
  assert.equal(await page.locator('#playground .menu').isVisible(), true);
  assert.equal(await page.locator('#playground input[name=span]').count(), 0);
  assert.equal(await page.locator('#playground input[name=labels]').count(), 2);
  await page.locator('#playground input[name=labels][value=numbers]').check();

  const numbered = await labels(page, '#playground .octave');
  assert.ok(numbered.length > names.length);
  assert.ok(numbered.some(({ note }) => note % 12 !== 0));
  assert.ok(numbered.every(({ note, text }) => [0, 4, 5, 11].includes(note % 12) && text === String(note)));
  const preserved = await page.locator('#playground').evaluate((host) => {
    const root = host.shadowRoot;
    return {
      sameKey: root.querySelector('.key') === window.originalKey,
      sameScroll: root.querySelector('.keyboard').scrollLeft === window.originalScroll,
    };
  });
  assert.deepEqual(preserved, { sameKey: true, sameScroll: true });

  await page.locator('#playground input[name=labels][value=names]').check();
  const restored = await labels(page, '#playground .octave');
  assert.deepEqual(restored, names);
  assert.ok(restored.every(({ note }) => note % 12 === 0));
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#playground .menu').isHidden(), true);
  assert.equal(await page.locator('#playground .gear').getAttribute('aria-expanded'), 'false');
  await page.locator('#playground .gear').click();
  await page.locator('h1').click();
  assert.equal(await page.locator('#playground .menu').isHidden(), true);
  assert.deepEqual(errors, []);
  await page.close();
});

test('static label demos and the wide instrument show the approved direction', async () => {
  const { page, errors } = await open();
  assert.deepEqual(await labels(page, '#label-names .octave'), [
    { note: 48, text: 'C3' }, { note: 60, text: 'C4' }, { note: 72, text: 'C5' },
  ]);
  assert.deepEqual(await labels(page, '#label-numbers .octave'), [
    { note: 48, text: '48' }, { note: 52, text: '52' }, { note: 53, text: '53' },
    { note: 59, text: '59' }, { note: 60, text: '60' }, { note: 64, text: '64' },
    { note: 65, text: '65' }, { note: 71, text: '71' }, { note: 72, text: '72' },
  ]);
  await page.locator('#label-numbers').scrollIntoViewIfNeeded();
  const unobscured = await page.locator('#label-numbers').evaluate((host) =>
    [...host.shadowRoot.querySelectorAll('.octave')].every((label) => {
      const bounds = label.getBoundingClientRect();
      const hit = host.shadowRoot.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      return hit === label || label.contains(hit);
    }));
  assert.equal(unobscured, true);
  assert.equal(await page.locator('#wide-instrument .key').count(), 128);
  assert.equal(await page.locator('#wide-instrument [data-note="21"]').count(), 1);
  assert.equal(await page.locator('#wide-instrument [data-note="108"]').count(), 1);
  assert.match(await page.locator('#wide-summary').textContent(), /128 keys · notes 0–127/);
  assert.deepEqual(await shortcutNotes(page, '#wide-instrument'), Array.from({ length: 25 }, (_, i) => i + 52));
  assert.ok(await page.locator('#wide-instrument .keyboard').evaluate((element) => element.scrollWidth > element.clientWidth));
  const centered = await page.locator('#wide-instrument').evaluate((host) => {
    const root = host.shadowRoot;
    const board = root.querySelector('.keyboard').getBoundingClientRect();
    const first = root.querySelector('[data-note="52"]').getBoundingClientRect();
    const last = root.querySelector('[data-note="76"]').getBoundingClientRect();
    return Math.abs((first.left + last.right - board.left - board.right) / 2) <= 1;
  });
  assert.equal(centered, true);
  assert.deepEqual(errors, []);
  await page.close();
});

test('default keyboards keep the legacy range and C-only names', async () => {
  const { page, errors } = await open();
  const result = await page.evaluate(async () => {
    const { Keyboard } = await import('./keyboard.js');
    const element = document.createElement('div');
    document.body.append(element);
    const keyboard = new Keyboard(element, () => {}, () => {});
    keyboard.draw([{ key: 60 }], []);
    const single = {
      low: keyboard.low,
      high: keyboard.high,
      start: keyboard.start,
      shortcuts: [...element.querySelectorAll('kbd')].filter((shortcut) => shortcut.textContent)
        .map((shortcut) => Number(shortcut.closest('[data-note]').dataset.note)),
      labels: [...element.querySelectorAll('.octave')].map((label) => ({
        note: Number(label.closest('[data-note]').dataset.note),
        text: label.textContent,
      })),
    };
    keyboard.draw(Array.from({ length: 88 }, (_, i) => ({ key: i + 21 })), []);
    const wide = [keyboard.low, keyboard.high];
    element.remove();
    return { single, wide };
  });
  assert.deepEqual(result, {
    single: {
      low: 60,
      high: 84,
      start: 60,
      shortcuts: Array.from({ length: 25 }, (_, i) => i + 60),
      labels: [{ note: 60, text: 'C4' }, { note: 72, text: 'C5' }, { note: 84, text: 'C6' }],
    },
    wide: [36, 96],
  });
  assert.deepEqual(errors, []);
  await page.close();
});

test('phone layouts cap the slider by the viewport and keep the menu on screen', async () => {
  const { page, errors } = await open({ width: 390, height: 844 });
  await setWidth(page, 1060);
  const actual = await page.locator('#playground .keyboard').evaluate((element) => element.clientWidth);
  assert.ok(actual < 480 && actual < 1060);
  assert.equal(await page.locator('#width-value').textContent(), `1060px maximum · ${actual}px actual`);
  assert.equal(await page.locator('#playground .key').count(), 25);
  assert.deepEqual(await shortcutNotes(page, '#playground'), CENTERED_SHORTCUTS);
  await page.locator('#playground .gear').click();
  const menu = await page.locator('#playground .menu').boundingBox();
  assert.ok(menu.x >= 0 && menu.x + menu.width <= 390);
  await page.locator('#playground input[name=labels][value=numbers]').check();
  assert.ok((await labels(page, '#playground .octave')).some(({ note }) => note % 12 !== 0));
  assert.ok(await page.locator('#wide-instrument .keyboard').evaluate((element) => element.scrollWidth > element.clientWidth));
  assert.deepEqual(errors, []);
  await page.close();
});

test('touch-primary devices hide shortcut hints until a key is pressed', async () => {
  const { page, errors } = await open({ width: 390, height: 844 }, { hasTouch: true, isMobile: true });
  assert.equal(await page.evaluate(() => navigator.maxTouchPoints > 0 && matchMedia('(pointer: coarse)').matches), true);
  assert.deepEqual(await shortcutNotes(page, '#playground'), []);
  assert.equal(await page.locator('#playground kbd:visible').count(), 0);
  assert.match(await page.locator('#range-summary').textContent(), /shortcut hints hidden/);
  await page.keyboard.press('a');
  assert.deepEqual(await shortcutNotes(page, '#playground'), CENTERED_SHORTCUTS);
  assert.match(await page.locator('#range-summary').textContent(), /shortcuts 48–72/);
  assert.deepEqual(errors, []);
  await page.close();
});

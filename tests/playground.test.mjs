// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import {
  PRESETS,
  base64UrlToBytes,
  buildShareUrl,
  bytesToBase64Url,
  compressSfz,
  decompressSfz,
  readPlaygroundUrl,
} from '../web/playground.js';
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

async function open(path = '/playground.html', options = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    globalThis.__copied = [];
    const original = navigator.clipboard?.writeText?.bind(navigator.clipboard);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          globalThis.__copied.push(text);
          if (original)
            await original(text).catch(() => {});
        },
      },
    });
  });
  page.setDefaultTimeout(15000);
  await page.goto(`${server.url}${path}`);
  await page.locator('sfizz-player').waitFor();
  return { context, page, errors, player: page.locator('sfizz-player') };
}

test('base64url helpers round-trip empty and multi-chunk data and reject invalid input', () => {
  assert.equal(bytesToBase64Url(new Uint8Array()), '');
  assert.deepEqual(base64UrlToBytes(''), new Uint8Array());

  const large = new Uint8Array(70000);
  for (let i = 0; i < large.length; i++)
    large[i] = i % 256;

  const encoded = bytesToBase64Url(large);
  assert.doesNotMatch(encoded, /[+/=]/);
  assert.deepEqual(base64UrlToBytes(encoded), large);

  assert.throws(() => base64UrlToBytes('!not-base64!'));
  assert.throws(() => base64UrlToBytes('a'));
});

test('compressSfz and decompressSfz round-trip empty, Unicode, and organ preset', async () => {
  const organ = PRESETS.find((preset) => preset.id === 'organ').sfz;
  for (const sample of ['', 'label_cc12=Bass 16’ — café 🎹', organ]) {
    const compressed = await compressSfz(sample);
    assert.doesNotMatch(compressed, /[+/=]/);
    assert.equal(await decompressSfz(compressed), sample);
  }

  const organCompressed = await compressSfz(organ);
  assert.ok(organCompressed.length < 700, `expected compressed organ < 700 chars, got ${organCompressed.length}`);
});

test('buildShareUrl chooses shorter encoding, clears query, and preserves options', async () => {
  const organ = PRESETS.find((preset) => preset.id === 'organ').sfz;
  const organUrl = new URL(await buildShareUrl('https://example.com/playground.html?sfz=stale', {
    sfz: organ,
    base: 'https://example.com/samples/',
    keys: '36-72',
    labels: 'numbers',
    log: 'true',
    readonly: true,
  }));
  assert.equal(organUrl.search, '');
  const organHash = new URLSearchParams(organUrl.hash.slice(1));
  assert.ok(organHash.has('z'));
  assert.equal(organHash.has('sfz'), false);
  assert.equal(organHash.get('base'), 'https://example.com/samples/');
  assert.equal(organHash.get('keys'), '36-72');
  assert.equal(organHash.get('labels'), 'numbers');
  assert.equal(organHash.get('log'), 'true');
  assert.equal(organHash.get('readonly'), '1');

  const tiny = '<region> sample=*sine';
  const tinyUrl = new URL(await buildShareUrl('https://example.com/playground.html?sfz=old', { sfz: tiny }));
  assert.equal(tinyUrl.search, '');
  const tinyHash = new URLSearchParams(tinyUrl.hash.slice(1));
  assert.equal(tinyHash.get('sfz'), tiny);
  assert.equal(tinyHash.has('z'), false);
});

test('readPlaygroundUrl handles query, fragment, precedence, options, and corrupt input', async () => {
  const sfzQuery = '<region> sample=*saw';
  const sfzHash = '<region> sample=*triangle';
  const zQuery = await compressSfz('<region> sample=*square');
  const zHash = await compressSfz('<region> sample=*noise');

  const qPlain = await readPlaygroundUrl(`https://example.com/playground.html?${new URLSearchParams({ sfz: sfzQuery })}`);
  assert.equal(qPlain.sfz, sfzQuery);
  assert.equal(qPlain.readonly, false);

  const noSfz = await readPlaygroundUrl('https://example.com/playground.html?keys=48-72&labels=numbers');
  assert.equal(noSfz.sfz, undefined);
  assert.equal(noSfz.keys, '48-72');
  assert.equal(noSfz.labels, 'numbers');

  const hPlain = await readPlaygroundUrl(`https://example.com/playground.html#${new URLSearchParams({ sfz: sfzHash })}`);
  assert.equal(hPlain.sfz, sfzHash);

  const qComp = await readPlaygroundUrl(`https://example.com/playground.html?${new URLSearchParams({ z: zQuery })}`);
  assert.equal(qComp.sfz, '<region> sample=*square');

  const precedence = await readPlaygroundUrl(
    `https://example.com/playground.html?sfz=from-query&base=/q/&keys=24-48&readonly=1#${new URLSearchParams({ z: zHash, base: '/h/', labels: 'numbers', log: 'true', readonly: 'false' })}`,
  );
  assert.equal(precedence.sfz, '<region> sample=*noise');
  assert.equal(precedence.base, '/h/');
  assert.equal(precedence.keys, '24-48');
  assert.equal(precedence.labels, 'numbers');
  assert.equal(precedence.log, 'true');
  assert.equal(precedence.readonly, false);

  await assert.rejects(
    () => readPlaygroundUrl('https://example.com/playground.html#z=not-valid!!!'),
    /Could not read the SFZ from this link/,
  );

  const truncated = zHash.slice(0, Math.max(1, Math.floor(zHash.length / 2)));
  await assert.rejects(
    () => readPlaygroundUrl(`https://example.com/playground.html#z=${truncated}`),
    /Could not read the SFZ from this link/,
  );
});

test('default load renders Drawbar organ preset with no page errors', async () => {
  const { context, page, errors, player } = await open();
  assert.equal(await page.locator('#preset').inputValue(), 'organ');
  assert.equal(await player.evaluate((el) => el.text), PRESETS[0].sfz);
  assert.equal(await page.locator('#error').isVisible(), false);
  assert.equal(await page.locator('#options').evaluate((el) => el.open), false);
  assert.deepEqual(errors, []);
  await context.close();
});

test('query string ?sfz= populates the editor without rewriting location', async () => {
  const sfz = '<global>\nampeg_release=0.4\n<region> sample=*saw cutoff=900';
  const path = `/playground.html?${new URLSearchParams({ sfz })}`;
  const { context, page, errors, player } = await open(path);
  assert.equal(await player.evaluate((el) => el.text), sfz);
  assert.equal(await page.locator('#preset').inputValue(), '');
  assert.equal(new URL(page.url()).search, `?${new URLSearchParams({ sfz })}`);
  assert.equal(new URL(page.url()).hash, '');
  assert.deepEqual(errors, []);
  await context.close();
});

test('compressed hash link forwards all optional attributes and opens options panel', async () => {
  const sfz = '<region> sample=*sine key=60';
  const z = await compressSfz(sfz);
  const hash = new URLSearchParams({
    z,
    base: 'https://example.com/samples/',
    keys: '48-72',
    labels: 'numbers',
    log: 'true',
    readonly: '1',
  });
  const { context, page, errors, player } = await open(`/playground.html#${hash}`);
  assert.equal(await player.evaluate((el) => el.text), sfz);
  assert.equal(await player.getAttribute('base'), 'https://example.com/samples/');
  assert.equal(await player.getAttribute('keys'), '48-72');
  assert.equal(await player.getAttribute('labels'), 'numbers');
  assert.equal(await player.getAttribute('log'), 'true');
  assert.equal(await player.getAttribute('readonly'), '');
  assert.equal(await page.locator('#options').evaluate((el) => el.open), true);
  assert.equal(await page.locator('#base').inputValue(), 'https://example.com/samples/');
  assert.equal(await page.locator('#keys').inputValue(), '48-72');
  assert.deepEqual(errors, []);
  await context.close();
});

test('Copy SFZ and Copy link work end-to-end across tabs', async () => {
  const { context, page, errors, player } = await open();
  await page.locator('#copy-sfz').click();
  await page.waitForFunction(() => document.querySelector('#feedback')?.textContent === 'SFZ copied');
  assert.equal(await page.evaluate(() => globalThis.__copied.at(-1)), PRESETS[0].sfz);

  const edited = '<control>\nlabel_cc1=Drive\n<region> sample=*saw cutoff=600 cutoff_cc1=4000\n<region> sample=*sine transpose=-12';
  await player.locator('textarea').fill(edited);
  await page.locator('#copy-link').click();
  await page.waitForFunction(() => document.querySelector('#feedback')?.textContent === 'Link copied');
  const copiedUrl = await page.evaluate(() => globalThis.__copied.at(-1));
  assert.equal(page.url(), copiedUrl);
  assert.ok(new URL(copiedUrl).hash.length > 1);

  const second = await context.newPage();
  second.setDefaultTimeout(15000);
  await second.goto(copiedUrl);
  await second.locator('sfizz-player').waitFor();
  assert.equal(await second.locator('sfizz-player').evaluate((el) => el.text), edited);
  assert.deepEqual(errors, []);
  await context.close();
});

test('moving player sliders does not rewrite URL or clear selected preset', async () => {
  const { context, page, errors, player } = await open();
  const initialUrl = page.url();
  await player.locator('.volume').evaluate((input) => {
    input.value = '0.25';
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  });
  await page.waitForTimeout(550);
  assert.equal(page.url(), initialUrl);
  assert.equal(await page.locator('#preset').inputValue(), 'organ');
  assert.deepEqual(errors, []);
  await context.close();
});

test('switching presets pushes history and goBack restores previous patch', async () => {
  const { context, page, errors, player } = await open();
  const organ = PRESETS.find((preset) => preset.id === 'organ').sfz;
  const saw = PRESETS.find((preset) => preset.id === 'saw').sfz;

  await page.locator('#preset').selectOption('saw');
  await page.waitForFunction((expected) => document.querySelector('sfizz-player')?.text === expected, saw);
  assert.ok(new URL(page.url()).hash.length > 1);

  await page.goBack();
  await page.waitForFunction((expected) => document.querySelector('sfizz-player')?.text === expected, organ);
  assert.equal(await page.locator('#preset').inputValue(), 'organ');
  assert.deepEqual(errors, []);
  await context.close();
});

test('corrupt compressed link displays error banner cleanly with no page errors', async () => {
  const { context, page, errors, player } = await open('/playground.html#z=not-valid!!!');
  assert.equal(await page.locator('#error').isVisible(), true);
  assert.match(await page.locator('#error').textContent(), /Could not read the SFZ from this link/);
  assert.equal(await player.evaluate((el) => el.text), '');
  assert.deepEqual(errors, []);
  await context.close();
});

test('compressSfz and buildShareUrl reject text larger than MAX_SFZ_BYTES', async () => {
  const oversized = 'a'.repeat(2 * 1024 * 1024 + 1);
  await assert.rejects(() => compressSfz(oversized), /The SFZ text is too long/);
  await assert.rejects(
    () => buildShareUrl('https://example.com/playground.html', { sfz: oversized }),
    /The SFZ text is too long/,
  );
});

test('shows Could not copy when both clipboard API and execCommand fail', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => { throw new Error('denied'); } },
    });
    document.execCommand = () => false;
  });
  page.setDefaultTimeout(15000);
  await page.goto(`${server.url}/playground.html`);
  await page.locator('sfizz-player').waitFor();

  await page.locator('#copy-sfz').click();
  await page.waitForFunction(() => document.querySelector('#feedback')?.textContent === 'Could not copy');
  await page.locator('#copy-link').click();
  await page.waitForFunction(() => document.querySelector('#feedback')?.textContent === 'Could not copy');
  assert.deepEqual(errors, []);
  await context.close();
});

test('forwards base, keys, and labels onto default preset when URL has no SFZ text', async () => {
  const path = '/playground.html?keys=48-72&base=https://example.com/custom/&labels=numbers';
  const { context, page, errors, player } = await open(path);
  assert.equal(await page.locator('#preset').inputValue(), '');
  assert.equal(await player.evaluate((el) => el.text), PRESETS[0].sfz);
  assert.equal(await player.getAttribute('base'), 'https://example.com/custom/');
  assert.equal(await player.getAttribute('keys'), '48-72');
  assert.equal(await player.getAttribute('labels'), 'numbers');
  assert.equal(await page.locator('#options').evaluate((el) => el.open), true);
  assert.deepEqual(errors, []);
  await context.close();

  const keysOnly = await open('/playground.html?keys=48-72&labels=numbers');
  assert.equal(await keysOnly.page.locator('#preset').inputValue(), 'organ');
  assert.equal(await keysOnly.player.getAttribute('keys'), '48-72');
  assert.equal(await keysOnly.player.getAttribute('labels'), 'numbers');
  assert.equal(await keysOnly.page.locator('#options').evaluate((el) => el.open), true);
  assert.deepEqual(keysOnly.errors, []);
  await keysOnly.context.close();
});

test('goBack and goForward mount the player exactly once per navigation', async () => {
  const { context, page, errors } = await open();
  const organ = PRESETS.find((preset) => preset.id === 'organ').sfz;
  const saw = PRESETS.find((preset) => preset.id === 'saw').sfz;

  await page.locator('#preset').selectOption('saw');
  await page.waitForFunction((expected) => document.querySelector('sfizz-player')?.text === expected, saw);

  await page.evaluate(() => {
    globalThis.__mounts = 0;
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.tagName === 'SFIZZ-PLAYER')
            globalThis.__mounts++;
        }
      }
    });
    observer.observe(document.querySelector('#instrument'), { childList: true });
  });

  await page.goBack();
  await page.waitForFunction((expected) => document.querySelector('sfizz-player')?.text === expected, organ);
  assert.equal(await page.evaluate(() => globalThis.__mounts), 1);

  await page.goForward();
  await page.waitForFunction((expected) => document.querySelector('sfizz-player')?.text === expected, saw);
  assert.equal(await page.evaluate(() => globalThis.__mounts), 2);
  assert.deepEqual(errors, []);
  await context.close();
});

test('editing textarea updates the URL automatically after debounce without Copy link', async () => {
  const { context, page, errors, player } = await open();
  const edited = '<region> sample=*triangle cutoff=1200';
  await player.locator('textarea').fill(edited);
  await page.waitForFunction(() => location.hash.length > 1);
  const parsed = await readPlaygroundUrl(page.url());
  assert.equal(parsed.sfz, edited);
  assert.deepEqual(errors, []);
  await context.close();
});

test('switching presets immediately after an edit preserves the edit in Back history', async () => {
  const { context, page, errors, player } = await open();
  const edited = '<region> sample=*square key=64';
  const saw = PRESETS.find((preset) => preset.id === 'saw').sfz;

  await player.locator('textarea').fill(edited);
  await page.locator('#preset').selectOption('saw');
  await page.waitForFunction((expected) => document.querySelector('sfizz-player')?.text === expected, saw);

  await page.goBack();
  await page.waitForFunction((expected) => document.querySelector('sfizz-player')?.text === expected, edited);
  assert.deepEqual(errors, []);
  await context.close();
});

test('base field updates sfizz-player on change rather than on every input event', async () => {
  const { context, page, errors, player } = await open();
  await page.locator('#options summary').click();
  await page.locator('#base').evaluate((input) => {
    input.value = 'https://example.com/a';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.equal(await player.getAttribute('base'), null);

  await page.locator('#base').evaluate((input) => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  assert.equal(await player.getAttribute('base'), 'https://example.com/a');
  assert.deepEqual(errors, []);
  await context.close();
});

test('snare preset displays AVL Drumkits credits and switching away clears them', async () => {
  const { context, page, errors } = await open();
  assert.equal(await page.locator('#credits').textContent(), '');
  await page.locator('#preset').selectOption('snare');
  await page.waitForFunction(() => document.querySelector('#credits')?.textContent.includes('AVL Drumkits'));
  assert.equal(await page.locator('#credits').textContent(), 'AVL Drumkits by Glen MacArthur, CC BY-SA 3.0.');

  await page.locator('#preset').selectOption('organ');
  await page.waitForFunction(() => document.querySelector('#credits')?.textContent === '');
  assert.deepEqual(errors, []);
  await context.close();
});

test('Share button invokes navigator.share, ignores AbortError, and falls back to copy on error', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    globalThis.__shared = [];
    globalThis.__copied = [];
    globalThis.__shareMode = 'ok';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => { globalThis.__copied.push(text); } },
    });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data) => {
        globalThis.__shared.push(data);
        if (globalThis.__shareMode === 'abort') {
          const error = new Error('cancelled');
          error.name = 'AbortError';
          throw error;
        }
        if (globalThis.__shareMode === 'fail')
          throw new Error('share unavailable');
      },
    });
  });
  page.setDefaultTimeout(15000);
  await page.goto(`${server.url}/playground.html`);
  await page.locator('sfizz-player').waitFor();

  assert.equal(await page.locator('#share').isVisible(), true);
  await page.locator('#share').click();
  await page.waitForFunction(() => globalThis.__shared.length === 1);
  const shared = await page.evaluate(() => globalThis.__shared[0]);
  assert.equal(shared.title, 'SFZ playground');
  assert.equal(shared.url, page.url());
  assert.equal(await page.locator('#feedback').textContent(), '');

  await page.evaluate(() => { globalThis.__shareMode = 'abort'; });
  await page.locator('#share').click();
  await page.waitForFunction(() => globalThis.__shared.length === 2);
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => globalThis.__copied.length), 0);
  assert.equal(await page.locator('#feedback').textContent(), '');

  await page.evaluate(() => { globalThis.__shareMode = 'fail'; });
  await page.locator('#share').click();
  await page.waitForFunction(() => document.querySelector('#feedback')?.textContent === 'Link copied');
  assert.equal(await page.evaluate(() => globalThis.__copied.at(-1)), page.url());
  assert.deepEqual(errors, []);
  await context.close();
});

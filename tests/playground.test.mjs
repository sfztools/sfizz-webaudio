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
  assert.equal(qPlain.fromUrl, true);
  assert.equal(qPlain.sfz, sfzQuery);
  assert.equal(qPlain.readonly, false);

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

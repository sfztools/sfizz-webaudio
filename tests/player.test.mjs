// SPDX-License-Identifier: MIT

// Plays the built site in a browser. Run "npm test" after the build.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { serve } from './server.mjs';

const site = fileURLToPath(new URL('../build/site', import.meta.url));

// One second of a mono 16-bit WAV file with a constant level
function makeWav(level) {
  const rate = 48000;
  const wav = Buffer.alloc(44 + 2 * rate);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + 2 * rate, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(2 * rate, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(2 * rate, 40);
  for (let i = 0; i < rate; i++)
    wav.writeInt16LE(level * 32767, 44 + 2 * i);

  return wav;
}

const page = (body) => `<!DOCTYPE html><script type="module" src="/sfizz-player.js"></script>${body}`;

const files = {
  '/saw.html': page('<sfizz-player><pre>&lt;region&gt; sample=*saw cutoff=500 cutoff_cc20=1200</pre></sfizz-player>'),
  '/markdown.html': page('<pre><code class="language-sfz-play">&lt;region&gt; sample=*sine key=60\n</code></pre>'),
  '/samples.html': page(`<sfizz-player base="/library"><textarea>
    <control> default_path=Samples\\

    <region> key=60 sample=nowhere/../level #1.wav
    <region> key=62 sample=absent.wav</textarea></sfizz-player>`),
  '/unescaped.html': page('<sfizz-player><pre><region> sample=*sine</pre></sfizz-player>'),
  '/library.html': page('<sfizz-player src="/library/Programs/main.sfz"></sfizz-player>'),
  '/keyswitches.html': page(`<sfizz-player><textarea>
    <global> sw_lokey=36 sw_hikey=38 sw_default=36 lokey=48 hikey=72
    <region> sw_last=36 sw_label=Sine sample=*sine
    <region> sw_last=38 sample=*saw</textarea></sfizz-player>`),
  '/reload.html': page(`<sfizz-player base="/library/Samples"><textarea>
    <global> sw_lokey=36 sw_hikey=38 sw_default=36 lokey=48 hikey=70 cutoff=9000 cutoff_cc20=100
    <region> sw_last=36 sw_label=First sample=*silence
    <group> sw_last=38 sw_label=Second sample=*saw seq_length=2
    <region> seq_position=1
    <region> seq_position=2 volume=-40</textarea></sfizz-player>`),
  '/two.html': page('<sfizz-player>&lt;region&gt; sample=*sine</sfizz-player>'.repeat(2)),
  // The sample comes from an included file, inherits from its group, and is in another folder
  '/library/Programs/main.sfz': '#define $FOLDER Samples\n<control> label_cc30=Room label_key36=Kick\n#include "map/drums.sfzh"\n',
  '/library/Programs/map/drums.sfzh': '<group> sample=../$FOLDER/level #1.wav\n<region> key=36 pitch_keycenter=36\n',
  '/library/Samples/level #1.wav': makeWav(0.5),
};

let server;
let browser;

before(async () => {
  server = await serve(site, 0, files);
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function open(name, script = () => {}) {
  const tab = await browser.newPage();
  await tab.addInitScript(script);
  tab.setDefaultTimeout(15000);
  await tab.goto(`${server.url}/${name}`);
  const player = tab.locator('sfizz-player').first();
  return { tab, player, status: player.locator('.status') };
}

async function start(name, script) {
  const opened = await open(name, script);
  await opened.player.locator('.start').click();
  await opened.player.locator('.start').waitFor({ state: 'hidden' });
  return opened;
}

// The highest level that the player sends to the speakers during a moment
const peak = (player) => player.evaluate(async ({ engine }) => {
  const analyser = new AnalyserNode(engine.context, { fftSize: 8192 });
  engine.volume.connect(analyser);
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  const samples = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(samples);
  return Math.max(...samples.map(Math.abs));
});

const waitForText = (locator, text) => locator.filter({ hasText: text }).waitFor({ state: 'attached' });

test('plays with the computer keys', async () => {
  const { tab, player, status } = await start('saw.html');
  assert.ok(await peak(player) < 1e-4);
  await tab.keyboard.down('z');
  await waitForText(status, '1 voice');
  assert.ok(await peak(player) > 0.01);
  await tab.keyboard.up('z');
  await waitForText(status, '0 voices');
  await tab.close();
});

test('plays with the mouse, which can start the player', async () => {
  const { tab, player, status } = await open('saw.html');
  const key = player.locator('[data-note="60"]');
  await key.hover({ position: { x: 5, y: 120 } });
  await tab.mouse.down();
  await waitForText(status, '1 voice');
  await tab.mouse.up();
  await waitForText(status, '0 voices');
  await tab.close();
});

test('plays with MIDI messages', async () => {
  const { tab, player, status } = await start('saw.html');
  await player.evaluate((element) => element.receiveMidi([0x90, 64, 100]));
  await waitForText(status, '1 voice');
  await player.evaluate((element) => element.receiveMidi([0xb0, 20, 127]));
  assert.equal(await player.locator('.controls input').inputValue(), '1');
  await player.evaluate((element) => element.receiveMidi([0x90, 64, 0]));
  await waitForText(status, '0 voices');
  await tab.close();
});

test('only shows the controls that the example uses', async () => {
  const { tab, player } = await start('saw.html');
  assert.deepEqual(await player.locator('.controls span').allTextContents(), ['CC 20']);
  await tab.close();
});

test('shows the current keyswitch', async () => {
  const { tab, player } = await start('keyswitches.html');
  const current = player.locator('.current');
  await waitForText(player.locator('.keyswitch'), 'Keyswitch: Sine');
  assert.equal(await current.getAttribute('data-note'), '36');
  await player.locator('[data-note="38"]').click({ position: { x: 20, y: 120 } });
  // Named by its key, without a label
  await waitForText(player.locator('.keyswitch'), 'Keyswitch: D2');
  assert.equal(await current.getAttribute('data-note'), '38');
  // The other keys do not change it
  await tab.keyboard.down('z');
  await waitForText(player.locator('.status'), '1 voice');
  await tab.keyboard.up('z');
  assert.equal(await current.getAttribute('data-note'), '38');
  await tab.close();
});

test('loads the text again when it changes', async () => {
  const { tab, player, status } = await start('saw.html');
  await player.locator('textarea').fill('<region> sample=*sine key=60\n<region> sample=*sine key=61 not_an_opcode=1');
  await waitForText(status, '2 regions');
  await waitForText(player.locator('.problems'), 'not_an_opcode');
  // The keys write in the text, and do not play
  await player.locator('textarea').press('z');
  assert.match(await player.locator('textarea').inputValue(), /z/);
  assert.doesNotMatch(await status.textContent(), /voice/);
  await tab.close();
});

test('keeps the keyswitch, the round robin and the controls when the text changes', async () => {
  const { tab, player, status } = await start('reload.html');
  const play = async () => {
    await tab.keyboard.down('z');
    await waitForText(status, '1 voice');
    const level = await peak(player);
    await tab.keyboard.up('z');
    await waitForText(status, '0 voices');
    return level;
  };
  await player.locator('[data-note="38"]').click({ position: { x: 20, y: 120 } });
  await player.locator('.controls input').fill('0.25');
  assert.ok(await play() > 0.01);

  // The new sample takes several loads, before and after its download
  const area = player.locator('.editor textarea');
  await area.fill(`${await area.inputValue()}\n<region> sw_last=38 key=71 sample=level #1.wav`);
  await waitForText(status, '4 regions');
  await waitForText(player.locator('.keyswitch'), 'Second');
  assert.equal(await player.locator('.controls input').inputValue(), '0.25');
  await area.press('Escape');
  const second = await play();
  assert.ok(second > 1e-5 && second < 0.01, `the quiet region plays, at ${second}`);
  await tab.close();
});

test('turns the code blocks of Markdown into players', async () => {
  const { tab, status } = await start('markdown.html');
  await waitForText(status, '1 region');
  await tab.close();
});

test('downloads the samples of an example, and tells which are missing', async () => {
  const { tab, player, status } = await start('samples.html');
  await waitForText(status, '1 region');
  await waitForText(player.locator('.problems'), 'Samples/absent.wav');
  await tab.keyboard.down('z');
  assert.ok(await peak(player) > 0.05);
  await tab.close();
});

test('loads an instrument with its included files', async () => {
  const { tab, player, status } = await start('library.html');
  await waitForText(status, '1 region');
  assert.equal(await player.locator('.problems').isHidden(), true);
  assert.equal(await player.locator('.editor').isHidden(), true);
  assert.equal(await player.locator('[data-note="36"]').getAttribute('title'), 'C2: Kick');
  await tab.keyboard.down('z');
  assert.ok(await peak(player) > 0.05);
  await tab.close();
});

test('sends the computer keys to the last player used', async () => {
  const { tab, player, status } = await start('two.html');
  const second = tab.locator('sfizz-player').nth(1);
  await second.locator('.start').click();
  await second.locator('.start').waitFor({ state: 'hidden' });
  await tab.keyboard.down('z');
  await waitForText(second.locator('.status'), '1 voice');
  assert.doesNotMatch(await status.textContent(), /voice/);
  await tab.keyboard.up('z');
  await player.locator('.status').click();
  await tab.keyboard.down('z');
  await waitForText(status, '1 voice');
  await tab.close();
});

test('stops the notes of a player when another is used', async () => {
  const { tab, status } = await start('two.html');
  await tab.keyboard.down('z');
  await waitForText(status, '1 voice');
  await tab.locator('sfizz-player').nth(1).locator('textarea').click();
  await waitForText(status, '0 voices');
  await tab.close();
});

test('plays each MIDI message once with several players', async () => {
  const { tab, status } = await start('two.html', () => {
    const input = Object.assign(new EventTarget(), { name: 'Test', state: 'connected', open() {} });
    const access = Object.assign(new EventTarget(), { inputs: new Map([['test', input]]) });
    navigator.requestMIDIAccess = async () => access;
    window.sendMidi = (...data) => input.dispatchEvent(Object.assign(new Event('midimessage'), { data }));
  });
  for (const player of await tab.locator('sfizz-player').all()) {
    if (await player.locator('.start').isVisible()) {
      await player.locator('.start').click();
      await player.locator('.start').waitFor({ state: 'hidden' });
    }
    await player.locator('.midi').click();
    await waitForText(player.locator('.midi'), 'MIDI: Test');
  }
  const second = tab.locator('sfizz-player').nth(1).locator('.status');
  await tab.evaluate(() => window.sendMidi(0x90, 60, 100));
  await waitForText(second, /^1 voice$/);
  assert.doesNotMatch(await status.textContent(), /voice/);
  // All notes off
  await tab.evaluate(() => window.sendMidi(0xb0, 123, 0));
  await waitForText(second, '0 voices');
  await tab.close();
});

test('follows the changes of its attributes', async () => {
  const { tab, player, status } = await start('saw.html');
  await player.evaluate((element) => element.setAttribute('keys', '48-59'));
  assert.equal(await player.locator('[data-note]').count(), 12);
  await player.evaluate((element) => element.setAttribute('src', '/library/Programs/main.sfz'));
  assert.equal(await player.locator('.editor').isHidden(), true);
  await player.locator('.start').click();
  await waitForText(status, '1 region');
  assert.equal(await player.locator('[data-note="48"]').getAttribute('class'), 'key white silent');
  await tab.close();
});

test('tells when HTML took the headers of the text', async () => {
  const { tab, player } = await open('unescaped.html');
  await waitForText(player.locator('.problems'), 'textarea');
  await tab.close();
});

test('waits for the text when the script loads before it', async () => {
  const { tab } = await open('saw.html');
  const texts = await tab.evaluate(async () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const inner = frame.contentDocument;
    inner.open();
    inner.write('<body>');
    const script = Object.assign(inner.createElement('script'), { type: 'module', src: '/sfizz-player.js' });
    const loaded = new Promise((resolve) => { script.onload = resolve; });
    inner.head.append(script);
    await loaded;
    inner.write('<sfizz-player>');
    await undefined;
    inner.write('<textarea><region> key=1</textarea></sfizz-player>');
    inner.write('<pre><code class="language-sfz-play">&lt;region> key=2</code></pre>');
    inner.close();
    await new Promise((resolve) => { setTimeout(resolve); });
    return [...inner.querySelectorAll('sfizz-player')].map((player) => player.editor?.text);
  });
  assert.deepEqual(texts, ['<region> key=1', '<region> key=2']);
  await tab.close();
});

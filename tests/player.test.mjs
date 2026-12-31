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
  '/escape.html': page('<sfizz-player base="/"><textarea><region> key=60 sample=../../outside.com/escape.wav</textarea></sfizz-player>'),
  '/wide-switches.html': page(`<sfizz-player><textarea>
    <global> sw_lokey=12 sw_hikey=13 sw_default=12 lokey=36 hikey=96
    <region> sw_last=12 sw_label=Low sample=*sine
    <region> sw_last=13 sw_label=High sample=*saw</textarea></sfizz-player>`),
  '/wrapped-markdown.html': page('<div class="language-sfz-play highlight"><pre><code>&lt;region&gt; sample=*sine key=60\n</code></pre></div>'),
  '/markdown-options.html': '<!DOCTYPE html><script type="module">import { upgradeCodeBlocks } from "/sfizz-player.js"; upgradeCodeBlocks(document, { base: "/library/Samples/", keys: "48-59", readonly: true });</script><pre><code class="language-sfz-play">&lt;region&gt; key=50 sample=level #1.wav</code></pre>',
  '/meta-base.html': '<!DOCTYPE html><meta name="sfizz-base" content="/library/Samples/"><script type="module" src="/sfizz-player.js"></script><sfizz-player><textarea><region> key=60 sample=nowhere/../level #1.wav</textarea></sfizz-player><pre><code class="language-sfz-play">&lt;region&gt; key=60 sample=level #1.wav</code></pre>',
  '/meta-base-override.html': '<!DOCTYPE html><meta name="sfizz-base" content="/wrong/"><script type="module" src="/sfizz-player.js"></script><sfizz-player base="/library/Samples/"><textarea><region> key=60 sample=nowhere/../level #1.wav</textarea></sfizz-player>',
  '/library/Samples/meta-base-empty.html': '<!DOCTYPE html><meta name="sfizz-base" content=""><script type="module" src="/sfizz-player.js"></script><sfizz-player><textarea><region> key=60 sample=level #1.wav</textarea></sfizz-player>',
  '/log.html': page(`<sfizz-player log base="/library/Samples"><textarea>
    <group> lokey=48 hikey=72 ampeg_release=0.15
    <region> lovel=1 hivel=63 sample=*sine
    <region> lovel=64 hivel=127 sample=level #1.wav
    <region> lovel=64 hivel=127 sample=*saw volume=-12
    <region> trigger=release sample=*triangle volume=-18</textarea></sfizz-player>`),
  '/meta-log.html': '<!DOCTYPE html><meta name="sfizz-log" content="true"><script type="module" src="/sfizz-player.js"></script><sfizz-player><textarea><region> key=60 sample=*sine</textarea></sfizz-player><sfizz-player log="false"><textarea><region> key=60 sample=*saw</textarea></sfizz-player>',
  '/meta-labels.html': '<!DOCTYPE html><meta name="sfizz-labels" content="numbers"><script type="module" src="/sfizz-player.js"></script><sfizz-player keys="48-72"><textarea><region> key=60 sample=*sine</textarea></sfizz-player><sfizz-player keys="48-72" labels="names"><textarea><region> key=60 sample=*saw</textarea></sfizz-player>',
  '/engine.html': '<!DOCTYPE html><script type="module" src="/engine.js"></script>',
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
  // All notes off stops voices and clears held key lights
  await tab.evaluate(() => window.sendMidi(0xb0, 123, 0));
  await waitForText(second, '0 voices');
  assert.equal(await tab.locator('sfizz-player').nth(1).locator('.key.on').count(), 0);
  await tab.close();
});

test('follows the changes of its attributes', async () => {
  const { tab, player, status } = await start('saw.html');
  // Changing keys or readonly keeps the running engine alive
  await player.evaluate((element) => element.setAttribute('keys', '48-59'));
  assert.equal(await player.locator('[data-note]').count(), 12);
  assert.equal(await player.evaluate((element) => element.ready), true);
  await player.evaluate((element) => element.setAttribute('readonly', ''));
  assert.equal(await player.locator('textarea').evaluate((el) => el.readOnly), true);
  assert.equal(await player.evaluate((element) => element.ready), true);
  // Changing src stops and switches to the new instrument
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
    return [...inner.querySelectorAll('sfizz-player')].map((player) => player.text);
  });
  assert.deepEqual(texts, ['<region> key=1', '<region> key=2']);
  await tab.close();
});

test('works with Engine directly on a custom AudioContext and routing', async () => {
  const tab = await browser.newPage();
  tab.setDefaultTimeout(15000);
  await tab.goto(`${server.url}/engine.html`);
  const result = await tab.evaluate(async () => {
    const { Engine } = await import('/engine.js');
    const context = new AudioContext();
    await context.resume();
    const analyser = new AnalyserNode(context, { fftSize: 8192 });
    const engine = await Engine.create({ context, destination: analyser });
    const fromUrl = await engine.load('/library/Programs/main.sfz');
    const fromText = await engine.load('/library/Samples/', {
      text: '<region> key=60 sample=level #1.wav',
      keepFiles: true,
    });
    engine.noteOn(60, 0.9);
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    const samples = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(samples);
    const level = Math.max(...samples.map(Math.abs));
    engine.noteOff(60);
    engine.close();
    await context.close();
    return {
      sameContext: engine.context === context,
      urlRegions: fromUrl.regions,
      textRegions: fromText.regions,
      level,
    };
  });
  assert.equal(result.sameContext, true);
  assert.equal(result.urlRegions, 1);
  assert.equal(result.textRegions, 1);
  assert.ok(result.level > 0.05);
  await tab.close();
});

test('refuses to download sample paths that escape the host', async () => {
  const tab = await browser.newPage();
  tab.setDefaultTimeout(15000);
  const requests = [];
  tab.on('request', (request) => requests.push(request.url()));
  await tab.goto(`${server.url}/escape.html`);
  const player = tab.locator('sfizz-player').first();
  await player.evaluate((el) => el.start());
  await waitForText(player.locator('.problems'), 'outside.com/escape.wav');
  assert.equal(requests.some((url) => url.includes('outside.com')), false);
  await tab.close();
});

test('supports programmatic text, await start(), press/release, and events', async () => {
  const { tab, player, status } = await open('keyswitches.html');
  const events = await player.evaluate(async (el) => {
    const log = [];
    el.addEventListener('load', ({ detail }) => log.push(['load', detail.regions]));
    el.addEventListener('keyswitch', ({ detail }) => log.push(['keyswitch', detail.key, detail.name]));
    await el.start();
    el.press(38);
    el.release(38);
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    el.press(60, 0.9);
    return log;
  });
  await waitForText(status, '1 voice');
  await player.evaluate((el) => { el.release(60); });
  await waitForText(status, '0 voices');
  assert.deepEqual(events[0], ['load', 2]);
  assert.ok(events.some(([type, key]) => type === 'keyswitch' && key === 38));

  await player.evaluate((el) => { el.text = '<region> sample=*sine key=60'; });
  await waitForText(status, '1 region');
  assert.equal(await player.evaluate((el) => el.text), '<region> sample=*sine key=60');
  await tab.close();
});

test('shows keyswitches even on wide instruments and preserves octave shift on reload', async () => {
  const { tab, player, status } = await start('wide-switches.html');
  assert.equal(await player.locator('[data-note="12"]').count(), 1);
  assert.equal(await player.locator('[data-note="12"]').getAttribute('class'), 'key white switch current');

  // Shift octave down, edit text, and check that the Z shortcut stays on the shifted key
  const before = await player.locator('[data-note]:has(kbd:text-is("Z"))').getAttribute('data-note');
  await player.locator('.down').click();
  const shifted = await player.locator('[data-note]:has(kbd:text-is("Z"))').getAttribute('data-note');
  assert.equal(Number(shifted), Number(before) - 12);
  await player.evaluate((el) => { el.text = `${el.text}\n<region> sw_last=12 key=97 sample=*sine`; });
  await waitForText(status, '3 regions');
  const after = await player.locator('[data-note]:has(kbd:text-is("Z"))').getAttribute('data-note');
  assert.equal(after, shifted);
  await tab.close();
});

test('upgrades wrapped Markdown code blocks and exports upgradeCodeBlocks', async () => {
  const { tab, status } = await start('wrapped-markdown.html');
  await waitForText(status, '1 region');
  const count = await tab.evaluate(async () => {
    const { upgradeCodeBlocks } = await import('/sfizz-player.js');
    const box = document.createElement('div');
    box.innerHTML = '<pre class="language-sfz-play"><code>&lt;region&gt; sample=*saw</code></pre>';
    document.body.append(box);
    upgradeCodeBlocks(box);
    return box.querySelectorAll('sfizz-player').length;
  });
  assert.equal(count, 1);
  await tab.close();
});

test('upgradeCodeBlocks applies options on initial load and dynamically', async () => {
  // Initial page load via static import + upgradeCodeBlocks(document, options)
  {
    const { tab, player, status } = await start('markdown-options.html');
    await waitForText(status, '1 region');
    assert.equal(await player.locator('.problems').isHidden(), true);
    assert.equal(await player.locator('[data-note]').count(), 12);
    assert.equal(await player.locator('textarea').evaluate((el) => el.readOnly), true);
    await tab.close();
  }

  const { tab } = await start('wrapped-markdown.html');
  const attrs = await tab.evaluate(async () => {
    const { upgradeCodeBlocks } = await import('/sfizz-player.js');
    const box = document.createElement('div');
    box.innerHTML = '<pre class="language-sfz-play"><code>&lt;region&gt; sample=*saw</code></pre>'
      + '<pre class="language-sfz-play"><code>&lt;region&gt; sample=*sine</code></pre>';
    document.body.append(box);
    upgradeCodeBlocks(box, { base: '/assets/samples/', keys: '36-60', readonly: true });
    return [...box.querySelectorAll('sfizz-player')].map((p) => ({
      base: p.getAttribute('base'),
      keys: p.getAttribute('keys'),
      readonly: p.hasAttribute('readonly'),
    }));
  });
  assert.deepEqual(attrs, [
    { base: '/assets/samples/', keys: '36-60', readonly: true },
    { base: '/assets/samples/', keys: '36-60', readonly: true },
  ]);

  // Without options, no attributes are set
  const bare = await tab.evaluate(async () => {
    const { upgradeCodeBlocks } = await import('/sfizz-player.js');
    const box = document.createElement('div');
    box.innerHTML = '<pre class="language-sfz-play"><code>&lt;region&gt; sample=*saw</code></pre>';
    document.body.append(box);
    upgradeCodeBlocks(box);
    const p = box.querySelector('sfizz-player');
    return { base: p.getAttribute('base'), keys: p.getAttribute('keys'), readonly: p.hasAttribute('readonly') };
  });
  assert.deepEqual(bare, { base: null, keys: null, readonly: false });
  await tab.close();
});

test('meta name="sfizz-base" sets base, element attribute overrides it, empty falls back to page folder', async () => {
  // Meta tag provides the base for both HTML players and upgraded Markdown code blocks
  {
    const { tab, player, status } = await start('meta-base.html');
    await waitForText(status, '1 region');
    assert.equal(await player.locator('.problems').isHidden(), true);
    const second = tab.locator('sfizz-player').nth(1);
    await second.locator('.start').click();
    await second.locator('.start').waitFor({ state: 'hidden' });
    await waitForText(second.locator('.status'), '1 region');
    assert.equal(await second.locator('.problems').isHidden(), true);
    await tab.close();
  }

  // Element's own base attribute takes precedence over the meta tag
  {
    const { tab, player, status } = await start('meta-base-override.html');
    await waitForText(status, '1 region');
    assert.equal(await player.locator('.problems').isHidden(), true);
    await tab.close();
  }

  // Empty meta content falls back to the folder of the page
  {
    const { tab, player, status } = await start('library/Samples/meta-base-empty.html');
    await waitForText(status, '1 region');
    assert.equal(await player.locator('.problems').isHidden(), true);
    await tab.close();
  }
});

test('removes MIDI statechange listeners on stop and cancels stop-during-start', async () => {
  const { tab, player } = await open('saw.html', () => {
    const input = Object.assign(new EventTarget(), { name: 'Test', state: 'connected', open() {} });
    let stateListeners = 0;
    const access = Object.assign(new EventTarget(), { inputs: new Map([['test', input]]) });
    const add = access.addEventListener.bind(access);
    const remove = access.removeEventListener.bind(access);
    access.addEventListener = (type, fn, opts) => { if (type === 'statechange') stateListeners++; return add(type, fn, opts); };
    access.removeEventListener = (type, fn, opts) => { if (type === 'statechange') stateListeners--; return remove(type, fn, opts); };
    navigator.requestMIDIAccess = async () => access;
    window.midiListenerCount = () => stateListeners;
  });
  // Stop immediately while start() is still initializing
  const stoppedEarly = await player.evaluate(async (el) => {
    const p = el.start();
    el.stop();
    await p;
    return { ready: el.ready, hasEngine: Boolean(el.engine) };
  });
  assert.deepEqual(stoppedEarly, { ready: false, hasEngine: false });

  // Start, connect MIDI twice, then stop: listener count must return to 0
  await player.evaluate((el) => el.start());
  await player.locator('.midi').click();
  await player.locator('.midi').click();
  assert.equal(await tab.evaluate(() => window.midiListenerCount()), 1);
  await player.evaluate((el) => el.stop());
  assert.equal(await tab.evaluate(() => window.midiListenerCount()), 0);
  await tab.close();
});

test('gear menu switches pitch labels and closes on Escape or outside click', async () => {
  const { tab, player } = await open('saw.html');
  const gear = player.locator('.gear');
  const menu = player.locator('.menu');

  assert.equal(await menu.isHidden(), true);
  await gear.click();
  assert.equal(await menu.isVisible(), true);
  assert.equal(await gear.getAttribute('aria-expanded'), 'true');

  // Switch to MIDI note numbers (C, E, F, B)
  await menu.locator('input[name="labels"][value="numbers"]').check();
  assert.equal(await player.locator('[data-note="60"] > .octave').textContent(), '60');
  assert.equal(await player.locator('[data-note="64"] > .octave').textContent(), '64');
  assert.equal(await player.locator('[data-note="65"] > .octave').textContent(), '65');
  assert.equal(await player.locator('[data-note="71"] > .octave').textContent(), '71');

  // Escape closes the menu
  await tab.keyboard.press('Escape');
  assert.equal(await menu.isHidden(), true);
  assert.equal(await gear.getAttribute('aria-expanded'), 'false');

  // Reopen, switch back to names, close by clicking outside
  await gear.click();
  await menu.locator('input[name="labels"][value="names"]').check();
  assert.equal(await player.locator('[data-note="60"] > .octave').textContent(), 'C4');
  assert.equal(await player.locator('[data-note="64"] > .octave').count(), 0);
  await player.locator('.editor').click();
  assert.equal(await menu.isHidden(), true);
  await tab.close();
});

test('region trigger log shows non-repeating history, multi-layer/release opcodes, and respects opt-in options', async () => {
  // Off by default, can be enabled from the gear menu
  {
    const { tab, player } = await start('saw.html');
    assert.equal(await player.locator('.log').isHidden(), true);
    await player.locator('.gear').click();
    await player.locator('.menu input[name="log"]').check();
    assert.equal(await player.locator('.log').isVisible(), true);
    await player.evaluate((el) => { el.press(60, 0.8); el.release(60); });
    await waitForText(player.locator('.log'), '*saw');
    await player.locator('.menu input[name="log"]').uncheck();
    assert.equal(await player.locator('.log').isHidden(), true);
    await tab.close();
  }

  // <meta name="sfizz-log"> enables logging site-wide; log="false" overrides it
  {
    const { tab } = await open('meta-log.html');
    assert.equal(await tab.locator('sfizz-player').nth(0).locator('.log').isVisible(), true);
    assert.equal(await tab.locator('sfizz-player').nth(1).locator('.log').isHidden(), true);
    await tab.close();
  }

  // upgradeCodeBlocks supports { log: true / false }
  {
    const { tab } = await open('wrapped-markdown.html');
    const result = await tab.evaluate(async () => {
      const { upgradeCodeBlocks } = await import('/sfizz-player.js');
      const box = document.createElement('div');
      box.innerHTML = '<pre class="language-sfz-play"><code>&lt;region&gt; sample=*saw</code></pre>';
      document.body.append(box);
      upgradeCodeBlocks(box, { log: true });
      const p = box.querySelector('sfizz-player');
      return { hasLog: p.hasAttribute('log'), visible: !p.shadowRoot.querySelector('.log').hidden };
    });
    assert.deepEqual(result, { hasLog: true, visible: true });
    await tab.close();
  }

  // Multi-layer velocity trigger, release trigger, non-repeating history expansion, inline opcodes, and 10-entry cap
  {
    const { tab, player } = await start('log.html');
    const log = player.locator('.log');
    assert.equal(await log.isVisible(), true);

    const events = await player.evaluate(async (el) => {
      const seen = [];
      el.addEventListener('trigger', ({ detail }) => seen.push(detail));
      el.press(60, 0.3);  // region 0: *sine
      el.release(60);     // region 3: release *triangle
      await new Promise((r) => setTimeout(r, 80));
      el.press(64, 0.9);  // regions 1 & 2: level #1.wav + *saw
      el.release(64);     // region 3: release *triangle
      await new Promise((r) => setTimeout(r, 120));
      return seen;
    });
    assert.ok(events.length >= 4);
    assert.ok(events.some((e) => e.trigger === 'note-on' && e.regions.length === 2));
    assert.ok(events.some((e) => e.trigger === 'release' && e.regions[0].sample === '*triangle'));

    // Collapsed shows only 1 row (latest trigger: release *triangle)
    assert.equal(await log.locator('.log-entry').count(), 1);
    await waitForText(log.locator('.log-entry').first(), '*triangle');
    assert.equal(await log.locator('.log-toggle').textContent(), '+3 ▾');

    // Expand history: row 0 stays in place without duplication (4 total rows, not 5)
    await log.locator('.log-toggle').click();
    assert.equal(await log.locator('.log-entry').count(), 4);
    assert.equal(await log.locator('.log-toggle').textContent(), '4 ▴');

    // Row 1 is the multi-layer E4 hit (level #1.wav +1)
    const multiRow = log.locator('.log-entry').nth(1);
    assert.match(await multiRow.textContent(), /level #1\.wav/);
    assert.match(await multiRow.textContent(), /\+1/);

    // Clicking the multi-layer row opens its resolved syntax-highlighted opcodes for both regions
    await multiRow.locator('.log-main').click();
    const opcodes = await multiRow.locator('.log-opcodes').textContent();
    assert.match(opcodes, /<region>.*sample=level #1\.wav.*ampeg_release=0\.15/);
    assert.match(opcodes, /<region>.*sample=\*saw.*volume=-12/);

    // Triggering >10 events caps history at 10
    await player.evaluate(async (el) => {
      for (let i = 0; i < 8; i++) {
        el.press(60 + (i % 5), 0.25);
        el.release(60 + (i % 5));
      }
      await new Promise((r) => setTimeout(r, 150));
    });
    assert.equal(await log.locator('.log-entry').count(), 10);
    await tab.close();
  }
});

test('Engine.setTrace emits live trigger events with resolved opcodes', async () => {
  const tab = await browser.newPage();
  tab.setDefaultTimeout(15000);
  await tab.goto(`${server.url}/engine.html`);
  const triggered = await tab.evaluate(async () => {
    const { Engine } = await import('/engine.js');
    const context = new AudioContext();
    await context.resume();
    const engine = await Engine.create({ context, destination: null });
    const seen = [];
    engine.ontrigger = (event) => seen.push(event);
    engine.setTrace(true);
    await engine.load('/library/Samples/', {
      text: '<group> lokey=48 hikey=72\n<region> sample=*saw cutoff=900',
    });
    engine.noteOn(60, 0.75);
    await new Promise((resolve) => { setTimeout(resolve, 150); });
    engine.noteOff(60);
    engine.close();
    await context.close();
    return seen;
  });
  assert.equal(triggered.length, 1);
  assert.equal(triggered[0].note, 60);
  assert.equal(triggered[0].trigger, 'note-on');
  assert.equal(triggered[0].regions[0].sample, '*saw');
  assert.match(triggered[0].regions[0].opcodes, /cutoff1?=900/);
  await tab.close();
});

test('meta name="sfizz-labels" and labels attribute configure pitch labels without restarting', async () => {
  const { tab } = await open('meta-labels.html');
  const first = tab.locator('sfizz-player').nth(0);
  const second = tab.locator('sfizz-player').nth(1);

  // Meta tag sets MIDI note numbers by default and checks the matching menu radio
  assert.equal(await first.locator('[data-note="60"] > .octave').textContent(), '60');
  assert.equal(await first.locator('[data-note="64"] > .octave').textContent(), '64');
  assert.equal(await first.locator('.menu input[name="labels"][value="numbers"]').isChecked(), true);

  // Element labels="names" overrides the meta tag
  assert.equal(await second.locator('[data-note="60"] > .octave').textContent(), 'C4');
  assert.equal(await second.locator('[data-note="64"] > .octave').count(), 0);
  assert.equal(await second.locator('.menu input[name="labels"][value="names"]').isChecked(), true);

  // Changing labels while running keeps the engine alive and updates labels
  await second.locator('.start').click();
  await second.locator('.start').waitFor({ state: 'hidden' });
  await second.evaluate((el) => el.setAttribute('labels', 'numbers'));
  assert.equal(await second.evaluate((el) => el.ready), true);
  assert.equal(await second.locator('[data-note="60"] > .octave').textContent(), '60');
  assert.equal(await second.locator('[data-note="64"] > .octave').textContent(), '64');

  // upgradeCodeBlocks supports { labels }
  const upgraded = await tab.evaluate(async () => {
    const { upgradeCodeBlocks } = await import('/sfizz-player.js');
    const box = document.createElement('div');
    box.innerHTML = '<pre class="language-sfz-play"><code>&lt;region&gt; sample=*saw</code></pre>';
    document.body.append(box);
    upgradeCodeBlocks(box, { labels: 'names' });
    const p = box.querySelector('sfizz-player');
    return { attr: p.getAttribute('labels'), c4: p.shadowRoot.querySelector('[data-note="60"] > .octave')?.textContent };
  });
  assert.deepEqual(upgraded, { attr: 'names', c4: 'C4' });
  await tab.close();
});

test('hides keyboard shortcut hints on touch-primary devices until a mapped key is pressed', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const tab = await context.newPage();
  tab.setDefaultTimeout(15000);
  await tab.goto(`${server.url}/two.html`);
  const first = tab.locator('sfizz-player').nth(0);
  const second = tab.locator('sfizz-player').nth(1);

  assert.equal(await tab.evaluate(() => navigator.maxTouchPoints > 0 && matchMedia('(pointer: coarse)').matches), true);
  assert.equal(await first.locator('kbd:visible').count(), 0);
  assert.equal(await second.locator('kbd:visible').count(), 0);

  // Unmapped keys and mapped keys inside form controls keep shortcuts hidden
  await tab.keyboard.press('a');
  assert.equal(await first.locator('kbd:visible').count(), 0);
  await first.locator('.gear').click();
  await first.locator('.menu input[name="labels"][value="names"]').focus();
  await tab.keyboard.press('z');
  assert.equal(await first.locator('kbd:visible').count(), 0);
  await tab.keyboard.press('Escape');
  await tab.evaluate(() => document.activeElement?.blur());

  // Pressing a mapped playing key outside form controls restores hints across all players
  await tab.keyboard.press('z');
  assert.ok(await first.locator('kbd:visible').count() > 0);
  assert.ok(await second.locator('kbd:visible').count() > 0);
  await context.close();
});

test('pointer clicks span soft velocities (< 26) near the top to full velocity at the bottom', async () => {
  const { tab, player } = await start('log.html');
  const key = player.locator('[data-note="60"]');

  await key.hover({ position: { x: 10, y: 12 } });
  await tab.mouse.down();
  await waitForText(player.locator('.log-entry').first(), '*sine');
  const soft = await player.locator('.log-meta').first().textContent();
  await tab.mouse.up();
  const softVel = Number(soft.match(/v(\d+)/)?.[1]);
  assert.ok(softVel >= 1 && softVel <= 15, `expected soft velocity <= 15 near top of key, got ${soft}`);

  await key.hover({ position: { x: 10, y: 130 } });
  await tab.mouse.down();
  await waitForText(player.locator('.log-entry').first(), 'level #1.wav');
  const loud = await player.locator('.log-meta').first().textContent();
  await tab.mouse.up();
  const loudVel = Number(loud.match(/v(\d+)/)?.[1]);
  assert.equal(loudVel, 127);
  await tab.close();
});

test('playground plays the drawbar organ from both ?sfz= and compressed #z= links', async () => {
  const { PRESETS, compressSfz } = await import('../web/playground.js');
  const organ = PRESETS.find((preset) => preset.id === 'organ').sfz;
  const compressed = await compressSfz(organ);

  for (const path of [
    `playground.html?${new URLSearchParams({ sfz: organ })}`,
    `playground.html#${new URLSearchParams({ z: compressed })}`,
  ]) {
    const { tab, player, status } = await start(path);
    assert.equal(await status.textContent(), '18 regions');
    const controlLabels = await player.locator('.controls label span').allTextContents();
    assert.ok(controlLabels.includes("Bass 16'"), `missing Bass 16' control in ${controlLabels}`);
    assert.ok(controlLabels.includes('Rotary'), `missing Rotary control in ${controlLabels}`);
    assert.ok(controlLabels.includes('Tone'), `missing Tone control in ${controlLabels}`);
    assert.match(await player.locator('.keyswitch').textContent(), /Slow rotary/);

    await player.evaluate((el) => el.press(60, 0.8));
    assert.ok(await peak(player) > 0.01, `expected audible output for ${path}`);
    await player.evaluate((el) => el.release(60));
    await tab.close();
  }
});


// SPDX-License-Identifier: MIT

// <sfizz-player> shows and plays an SFZ instrument. See README.md.

import { Engine, downloadUrl } from './engine.js';
import { Keyboard, offsetOfKey } from './keyboard.js';
import { connectMidi, midiAllowed, midiSupported } from './midi.js';

const USUAL_CONTROLS = { 1: 'Modulation', 7: 'Volume', 10: 'Pan', 11: 'Expression', 64: 'Sustain pedal' };
const RELOAD_DELAY = 400; // After the last change of the text, in milliseconds

const TEMPLATE = document.createElement('template');
TEMPLATE.innerHTML = `
<link rel="stylesheet" href="${new URL('sfizz-player.css', import.meta.url)}">
<section class="player" part="player">
  <div class="editor" hidden>
    <pre aria-hidden="true"></pre>
    <textarea aria-label="SFZ text" spellcheck="false" autocapitalize="off" autocomplete="off"></textarea>
  </div>
  <div class="bar">
    <button class="start" type="button">▶ Play</button>
    <span class="status" role="status"></span>
    <button class="midi" type="button" hidden>Connect MIDI</button>
    <label class="small">Velocity <input class="velocity" type="range" min="0.01" max="1" step="0.01" value="0.8"
      title="Velocity of the computer keys"></label>
    <label class="small">Volume <input class="volume" type="range" min="0" max="1" step="0.01" value="0.6"></label>
  </div>
  <progress hidden></progress>
  <ul class="problems" hidden></ul>
  <div class="controls" hidden></div>
  <div class="board">
    <button class="down" type="button" aria-label="Computer keys one octave down">‹</button>
    <div class="keyboard" role="group" aria-label="Keyboard"></div>
    <button class="up" type="button" aria-label="Computer keys one octave up">›</button>
  </div>
</section>`;

// The player which gets the computer keys and the MIDI messages
let active;
// The same function for all the players, so that each message is only heard once
const receiveMidi = (bytes) => active?.receiveMidi(bytes);

function dedent(text) {
  const lines = text.replace(/\t/g, '  ').split('\n');
  while (lines.length && !lines[0].trim())
    lines.shift();

  while (lines.length && !lines.at(-1).trim())
    lines.pop();

  const indents = lines.filter((line) => line.trim()).map((line) => line.search(/\S/));
  const indent = Math.min(...indents, Infinity);
  return lines.map((line) => line.slice(indent)).join('\n');
}

function highlight(text) {
  const pattern = /(?<comment>\/\/.*|\/\*[^]*?\*\/)|(?<header><\w+>)|(?<directive>#(?:define|include)\b)|(?<opcode>[\w$]+(?==))/g;
  const nodes = [];
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    const span = document.createElement('span');
    span.className = Object.keys(match.groups).find((name) => match.groups[name]);
    span.textContent = match[0];
    nodes.push(text.slice(end, match.index), span);
    end = match.index + match[0].length;
  }
  // A last empty line only shows with something after it
  nodes.push(`${text.slice(end)}\n`);
  return nodes;
}

const megabytes = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

export class SfizzPlayer extends HTMLElement {
  static observedAttributes = ['src'];

  constructor() {
    super();
    this.attachShadow({ mode: 'open' }).append(TEMPLATE.content.cloneNode(true));
    this.find = (selector) => this.shadowRoot.querySelector(selector);
    this.text = undefined;
    this.engine = undefined;
    this.held = new Map(); // The sources which hold each note
    this.sliders = new Map();
  }

  connectedCallback() {
    if (this.built)
      return;

    this.built = true;
    this.keyboard = new Keyboard(this.find('.keyboard'),
      (...args) => this.press(...args), (...args) => this.release(...args));
    this.keyboard.draw(Array.from({ length: 128 }, (_, key) => ({ key })), [], this.range);

    if (!this.hasAttribute('src'))
      this.buildEditor();

    this.find('.start').addEventListener('click', () => this.start());
    this.find('.midi').addEventListener('click', () => this.connectMidi());
    this.find('.down').addEventListener('click', () => this.shift(-12));
    this.find('.up').addEventListener('click', () => this.shift(12));
    this.find('.volume').addEventListener('input', () => this.updateVolume());
    // On touch screens, the sound can only start at the end of a touch
    for (const type of ['pointerdown', 'pointerup', 'focusin']) {
      this.shadowRoot.addEventListener(type, () => {
        active = this;
        if (this.engine?.context.state === 'suspended')
          this.engine.context.resume();
      });
    }
  }

  disconnectedCallback() {
    // The element may only be moving to another place of the page
    queueMicrotask(() => {
      if (!this.isConnected)
        this.stop();
    });
  }

  attributeChangedCallback(name, previous, value) {
    if (this.built && previous !== value)
      this.stop();
  }

  // "keys" is the lowest and the highest key to show, such as "36-60"
  get range() {
    const match = this.getAttribute('keys')?.match(/^\s*(\d+)\s*-\s*(\d+)\s*$/);
    const range = match && match.slice(1).map(Number);
    return range && range[0] < range[1] && range[1] < 128 ? range : undefined;
  }

  buildEditor() {
    this.text = dedent(this.textContent);
    const area = this.find('textarea');
    const colors = this.find('.editor pre');
    const update = () => {
      this.text = area.value;
      colors.replaceChildren(...highlight(area.value));
    };
    area.value = this.text;
    area.readOnly = this.hasAttribute('readonly');
    area.addEventListener('input', () => {
      update();
      clearTimeout(this.reloading);
      if (this.engine)
        this.reloading = setTimeout(() => this.load().catch((error) => this.showProblems([error.message])), RELOAD_DELAY);
    });
    area.addEventListener('scroll', () => {
      colors.scrollLeft = area.scrollLeft;
    });
    area.addEventListener('keydown', (event) => {
      if (event.key === 'Escape')
        area.blur();
    });
    update();
    this.find('.editor').hidden = false;
  }

  // Starting and loading

  start() {
    active = this;
    this.starting ??= this.startEngine().catch((error) => {
      this.stop();
      this.showProblems([error.message]);
    });
    return this.starting;
  }

  async startEngine() {
    this.find('.start').disabled = true;
    this.showStatus('Loading…');
    const engine = await Engine.create();
    if (!this.isConnected || this.engine) {
      engine.close();
      return;
    }

    this.engine = engine;
    engine.context.resume();
    engine.onvoices = (voices) => { this.showStatus(`${voices} voice${voices === 1 ? '' : 's'}`); };
    this.updateVolume();
    // A change of the text can cancel the first load
    while (!await this.load()) {
      if (this.engine !== engine)
        return;
    }

    this.find('.start').hidden = true;
    this.find('.midi').hidden = !midiSupported();
    // Play the key which started the player
    for (const [note, { velocity, sources }] of this.held) {
      engine.send('noteOn', note, velocity);
      if (sources.size === 0)
        setTimeout(() => this.release(note), 300);
    }

    if (await midiAllowed())
      this.connectMidi();
  }

  stop() {
    clearTimeout(this.reloading);
    this.engine?.close();
    this.engine = undefined;
    this.starting = undefined;
    for (const note of this.held.keys())
      this.keyboard.light(note, false);

    this.held.clear();
    this.sliders.clear();
    this.find('.controls').hidden = true;
    this.find('progress').hidden = true;
    this.find('.start').hidden = false;
    this.find('.start').disabled = false;
    this.showStatus('');
    this.showProblems([]);
  }

  // Returns false if another load replaced this one
  async load() {
    const { engine } = this;
    const src = this.getAttribute('src');
    const bar = this.find('progress');
    try {
      const url = src === null
        ? new URL('inline.sfz', downloadUrl(this.getAttribute('base') ?? '.'))
        : downloadUrl(src);
      const description = await engine.load(url, {
        text: src === null ? this.text : undefined,
        keepFiles: src === null,
        onprogress: ({ files, total, bytes }) => {
          bar.hidden = false;
          bar.max = total;
          bar.value = files;
          this.showStatus(`Loading ${files}/${total} files, ${megabytes(bytes)}`);
        },
      });
      this.showInstrument(description);
      return true;
    } catch (error) {
      if (error.name === 'AbortError')
        return false;

      throw error;
    } finally {
      if (this.engine === engine)
        bar.hidden = true;
    }
  }

  showInstrument({ loaded, regions, keys, keyswitches, controls, unknownOpcodes, missing }) {
    this.keyboard.draw(keys, keyswitches, this.range);
    for (const note of this.held.keys())
      this.keyboard.light(note, true);

    this.showControls(controls);
    this.showStatus(`${regions} region${regions === 1 ? '' : 's'}`);

    const problems = [];
    if (!loaded || regions === 0)
      problems.push('There is nothing to play.');

    if (missing.length)
      problems.push(`Could not download ${missing.length} file${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}`);

    if (unknownOpcodes.length)
      problems.push(`Opcodes that sfizz does not know: ${unknownOpcodes.join(', ')}`);

    this.showProblems(problems);
  }

  showControls(controls) {
    // The numbers from 128 are for the player itself, such as the velocity,
    // unless the instrument names them
    const shown = controls.filter(({ cc, label }) => (cc < 128 || label) && this.mentions(cc));
    const container = this.find('.controls');
    container.replaceChildren();
    container.hidden = shown.length === 0;
    this.sliders.clear();
    for (const { cc, label, value, default: initial } of shown) {
      const row = document.createElement('label');
      const name = document.createElement('span');
      name.textContent = label || USUAL_CONTROLS[cc] || `CC ${cc}`;
      name.title = `CC ${cc}`;
      const slider = document.createElement('input');
      Object.assign(slider, { type: 'range', min: 0, max: 1, step: 0.001, value });
      slider.title = 'Double-click to reset';
      const number = document.createElement('output');
      const show = (position) => {
        slider.value = position;
        number.textContent = Math.round(position * 127);
      };
      const set = (position) => {
        show(position);
        this.engine?.send('cc', cc, position);
      };
      slider.addEventListener('input', () => set(slider.valueAsNumber));
      slider.addEventListener('dblclick', () => set(initial));
      show(value);
      row.append(name, slider, number);
      container.append(row);
      this.sliders.set(cc, show);
    }
  }

  // sfizz always has a volume and a pan, which would distract from an example
  // that does not use them
  mentions(cc) {
    return this.text === undefined || ![7, 10].includes(cc) || new RegExp(`cc${cc}(?!\\d)`).test(this.text);
  }

  showStatus(text) {
    this.find('.status').textContent = text;
  }

  showProblems(problems) {
    const list = this.find('.problems');
    list.hidden = problems.length === 0;
    list.replaceChildren(...problems.map((problem) => {
      const item = document.createElement('li');
      item.textContent = problem;
      return item;
    }));
  }

  // Playing

  updateVolume() {
    // Closer to how loud it sounds than a linear gain
    if (this.engine)
      this.engine.volume.gain.value = this.find('.volume').valueAsNumber ** 2;
  }

  press(note, velocity, source) {
    if (note < 0 || note > 127)
      return;

    const { sources } = this.held.get(note) ?? { sources: new Set() };
    sources.add(source);
    this.held.set(note, { velocity, sources });
    this.keyboard.light(note, true);
    if (this.engine && this.find('.start').hidden)
      this.engine.send('noteOn', note, velocity);
    else
      this.start();
  }

  release(note, source, velocity = 0) {
    const sources = this.held.get(note)?.sources;
    if (!sources)
      return;

    sources.delete(source);
    // While the player starts, the note waits for it
    if (sources.size > 0 || !this.find('.start').hidden)
      return;

    this.held.delete(note);
    this.keyboard.light(note, false);
    this.engine?.send('noteOff', note, velocity);
  }

  releaseComputerKeys() {
    for (const [note, { sources }] of this.held) {
      for (const source of [...sources].filter((name) => name.startsWith('key')))
        this.release(note, source);
    }
  }

  shift(semitones) {
    this.releaseComputerKeys();
    this.keyboard.moveTo(this.keyboard.start + semitones);
  }

  keyDown(code) {
    const offset = offsetOfKey(code);
    if (offset < 0)
      return false;

    this.press(this.keyboard.start + offset, this.find('.velocity').valueAsNumber, `key${code}`);
    return true;
  }

  keyUp(code) {
    for (const [note, { sources }] of this.held) {
      if (sources.has(`key${code}`))
        this.release(note, `key${code}`);
    }
  }

  async connectMidi() {
    const button = this.find('.midi');
    try {
      await connectMidi(receiveMidi, (names) => {
        button.textContent = names.length ? `MIDI: ${names.join(', ')}` : 'MIDI: no device';
      });
    } catch {
      button.textContent = 'MIDI is blocked';
    }
  }

  receiveMidi([status, first, second]) {
    if (!this.engine)
      return;

    const value = second / 127;
    switch (status & 0xf0) {
      case 0x80:
        this.release(first, 'midi', value);
        break;
      case 0x90:
        if (second > 0)
          this.press(first, value, 'midi');
        else
          this.release(first, 'midi');
        break;
      case 0xa0:
        this.engine.send('polyAftertouch', first, value);
        break;
      case 0xb0:
        if (first === 120 || first === 123) {
          this.engine.send('allSoundOff');
          break;
        }
        this.engine.send('cc', first, value);
        this.sliders.get(first)?.(value);
        break;
      case 0xd0:
        this.engine.send('aftertouch', first / 127);
        break;
      case 0xe0:
        this.engine.send('pitchWheel', Math.max(-1, ((second << 7) + first - 8192) / 8191));
        break;
    }
  }
}

function isTyping(event) {
  const target = event.composedPath()[0];
  if (target.isContentEditable || target.matches?.('textarea, select'))
    return true;

  return target.matches?.('input') && !['range', 'button', 'checkbox', 'radio'].includes(target.type);
}

document.addEventListener('keydown', (event) => {
  // The other shortcuts of the page keep working until a player starts
  if (!active?.engine || event.ctrlKey || event.metaKey || event.altKey || isTyping(event))
    return;

  if (event.repeat ? offsetOfKey(event.code) >= 0 : active.keyDown(event.code))
    event.preventDefault();
});
document.addEventListener('keyup', (event) => active?.keyUp(event.code));
window.addEventListener('blur', () => active?.releaseComputerKeys());

/**
 * Turn the code blocks with the language "sfz-play" into players, so that Markdown
 * pages need no HTML.
 */
function upgradeCodeBlocks() {
  for (const code of document.querySelectorAll('pre > code.language-sfz-play')) {
    const player = document.createElement('sfizz-player');
    player.textContent = code.textContent;
    code.parentElement.replaceWith(player);
  }
}

if (!customElements.get('sfizz-player')) {
  customElements.define('sfizz-player', SfizzPlayer);
  upgradeCodeBlocks();
}

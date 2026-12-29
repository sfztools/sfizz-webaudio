// SPDX-License-Identifier: MIT

// <sfizz-player> shows and plays an SFZ instrument. See README.md.

import { Editor, dedent, highlight } from './editor.js';
import { Engine, downloadUrl, folderUrl } from './engine.js';
import { Keyboard, noteName, offsetOfKey } from './keyboard.js';
import { connectMidi, midiAllowed, midiSupported } from './midi.js';

const USUAL_CONTROLS = { 1: 'Modulation', 7: 'Volume', 10: 'Pan', 11: 'Expression', 64: 'Sustain pedal' };
const RELOAD_DELAY = 400; // After the last change of the text, in milliseconds
const MAX_LOG_ENTRIES = 10;
const ALL_KEYS = Array.from({ length: 128 }, (_, key) => ({ key }));
const NUMBER_PITCHES = new Set([0, 4, 5, 11]);
const PITCH_LABELS = {
  names: (note) => note % 12 === 0 ? noteName(note) : '',
  numbers: (note) => NUMBER_PITCHES.has(note % 12) ? String(note) : '',
};

const TEMPLATE = document.createElement('template');
TEMPLATE.innerHTML = `
<link rel="stylesheet" href="${new URL('sfizz-player.css', import.meta.url)}">
<section class="player">
  <div class="editor" hidden>
    <pre aria-hidden="true"></pre>
    <textarea aria-label="SFZ text" spellcheck="false" autocapitalize="off" autocomplete="off"></textarea>
  </div>
  <div class="bar">
    <button class="start" type="button">▶ Start</button>
    <span class="status" role="status"></span>
    <span class="keyswitch" role="status"></span>
    <button class="midi" type="button" hidden>Connect MIDI</button>
    <label class="small">Velocity <input class="velocity" type="range" min="0.01" max="1" step="0.01" value="0.8"
      title="Velocity of the computer keys"></label>
    <label class="small">Volume <input class="volume" type="range" min="0" max="1" step="0.01" value="0.6"></label>
    <button class="gear" type="button" aria-label="Display options" aria-expanded="false"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M6.87 3.28 L7 1.32 L9 1.32 L9.13 3.28 L10.53 3.86 L12.02 2.57 L13.43 3.98 L12.14 5.47 L12.72 6.87 L14.68 7 L14.68 9 L12.72 9.13 L12.14 10.53 L13.43 12.02 L12.02 13.43 L10.53 12.14 L9.13 12.72 L9 14.68 L7 14.68 L6.87 12.72 L5.47 12.14 L3.98 13.43 L2.57 12.02 L3.86 10.53 L3.28 9.13 L1.32 9 L1.32 7 L3.28 6.87 L3.86 5.47 L2.57 3.98 L3.98 2.57 L5.47 3.86 Z M8 5.7 a2.3 2.3 0 1 0 0 4.6 a2.3 2.3 0 1 0 0 -4.6 Z"/></svg></button>
    <div class="menu" hidden>
      <div class="group">
        <span class="group-title">Pitch labels</span>
        <label><input type="radio" name="labels" value="names" checked> C-only names (C3, C4…)</label>
        <label><input type="radio" name="labels" value="numbers"> C/E/F/B numbers (48, 52, 53, 59…)</label>
      </div>
      <div class="group">
        <span class="group-title">Inspector</span>
        <label><input type="checkbox" name="log"> Region trigger log</label>
      </div>
    </div>
  </div>
  <progress hidden></progress>
  <ul class="problems" hidden></ul>
  <div class="controls" hidden></div>
  <div class="board">
    <button class="down" type="button" aria-label="Computer keys one octave down">‹</button>
    <div class="keyboard" role="group" aria-label="Keyboard"></div>
    <button class="up" type="button" aria-label="Computer keys one octave up">›</button>
  </div>
  <div class="log" role="region" aria-label="Triggered regions" hidden></div>
</section>`;

const megabytes = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;
const sampleBasename = (path) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);

function parseBooleanOption(value) {
  return !['false', 'off', '0', 'no'].includes(String(value).trim().toLowerCase());
}

function parsePitchLabels(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  return Object.hasOwn(PITCH_LABELS, normalized) ? normalized : undefined;
}

const isTouchPrimary = () => navigator.maxTouchPoints > 0 && matchMedia('(pointer: coarse)').matches;

function isFormControl(event) {
  return event.composedPath().some((target) => target instanceof Element
    && target.closest('textarea, input, select, [contenteditable]:not([contenteditable="false"])'));
}

function createInfoIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'log-info');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('aria-hidden', 'true');
  const ring = document.createElementNS(ns, 'circle');
  ring.setAttribute('class', 'log-info-ring');
  ring.setAttribute('cx', '8');
  ring.setAttribute('cy', '8');
  ring.setAttribute('r', '6.75');
  const dot = document.createElementNS(ns, 'circle');
  dot.setAttribute('class', 'log-info-mark');
  dot.setAttribute('cx', '8');
  dot.setAttribute('cy', '4.85');
  dot.setAttribute('r', '0.95');
  const stem = document.createElementNS(ns, 'path');
  stem.setAttribute('class', 'log-info-stem');
  stem.setAttribute('d', 'M8 7.3v4.2');
  svg.append(ring, dot, stem);
  return svg;
}

function isTyping(event) {
  const target = event.composedPath()[0];
  if (target.isContentEditable || target.matches?.('textarea, select'))
    return true;

  return target.matches?.('input') && !['range', 'button', 'checkbox', 'radio'].includes(target.type);
}

export class SfizzPlayer extends HTMLElement {
  static observedAttributes = ['base', 'keys', 'labels', 'log', 'readonly', 'src'];

  // The player which gets the computer keys and the MIDI messages
  static #active;
  static #players = new Set();
  static #showShortcuts = !isTouchPrimary();
  // The same function for all the players, so that each message is only heard once
  static #receiveMidi = ({ data }) => SfizzPlayer.#active?.receiveMidi(data);

  static #activate(player) {
    if (SfizzPlayer.#active === player)
      return;

    // The end of these notes would go to the other player
    SfizzPlayer.#active?.#releaseHeld('', { force: true });
    SfizzPlayer.#active = player;
  }

  static #installListeners() {
    document.addEventListener('keydown', (event) => {
      if (!SfizzPlayer.#showShortcuts && !event.ctrlKey && !event.metaKey && !event.altKey
        && !isFormControl(event) && offsetOfKey(event.code) >= 0) {
        SfizzPlayer.#showShortcuts = true;
        for (const player of SfizzPlayer.#players)
          player.#setShowShortcuts(true);
      }

      // The other shortcuts of the page keep working until a player starts
      if (!SfizzPlayer.#active?.#engine || event.ctrlKey || event.metaKey || event.altKey || isTyping(event))
        return;

      if (event.repeat ? offsetOfKey(event.code) >= 0 : SfizzPlayer.#active.#keyDown(event.code))
        event.preventDefault();
    });
    document.addEventListener('keyup', (event) => SfizzPlayer.#active?.#keyUp(event.code));
    window.addEventListener('blur', () => SfizzPlayer.#active?.#releaseHeld('key'));
  }

  static {
    if (!customElements.get('sfizz-player'))
      SfizzPlayer.#installListeners();
  }

  #find;
  #engine;
  #starting;
  #startToken;
  #loading;
  #reloading;
  #ready = false; // Whether the instrument is loaded, and can play
  #held = new Map(); // The sources which hold each note
  #sliders = new Map();
  #keyboard;
  #editor;
  #pendingText;
  #description;
  #keyswitch;
  #disconnectMidi;
  #logEnabled = false;
  #logHistory = [];
  #logExpanded = false;
  #openOpcodeIds = new Set();
  #nextLogId = 0;
  #menuDismiss;

  constructor() {
    super();
    this.attachShadow({ mode: 'open' }).append(TEMPLATE.content.cloneNode(true));
    this.#find = (selector) => this.shadowRoot.querySelector(selector);
  }

  /**
   * The underlying audio engine while the player is running, or undefined.
   *
   * @returns {Engine | undefined}
   */
  get engine() {
    return this.#engine;
  }

  /**
   * Whether the instrument is loaded and ready to play.
   *
   * @returns {boolean}
   */
  get ready() {
    return this.#ready;
  }

  /**
   * The SFZ text shown in the editor.
   *
   * @returns {string}
   */
  get text() {
    if (this.#editor)
      return this.#editor.text;

    return this.#pendingText ?? dedent(this.textContent);
  }

  /**
   * Update the SFZ text in the editor and reload if running.
   *
   * @param {string} value
   */
  set text(value) {
    const next = String(value);
    if (!this.#editor) {
      this.#pendingText = next;
      return;
    }

    this.#editor.text = next;
    this.#reloadSoon();
  }

  connectedCallback() {
    // The text of the element may not be there while the page loads
    if (document.readyState === 'loading')
      document.addEventListener('DOMContentLoaded', () => { if (this.isConnected) this.#build(); }, { once: true });
    else
      this.#build();
  }

  #build() {
    if (this.#keyboard) {
      SfizzPlayer.#players.add(this);
      this.#setShowShortcuts(SfizzPlayer.#showShortcuts);
      return;
    }

    const initialText = this.#pendingText ?? dedent(this.textContent);
    this.#pendingText = undefined;
    this.#keyboard = new Keyboard(this.#find('.keyboard'),
      (...args) => this.press(...args), (...args) => this.release(...args));
    this.#keyboard.showShortcuts = SfizzPlayer.#showShortcuts;
    SfizzPlayer.#players.add(this);
    this.#editor = new Editor(this.#find('.editor'), initialText, () => this.#reloadSoon());
    this.#find('.start').addEventListener('click', () => this.start());
    this.#find('.midi').addEventListener('click', () => this.#connectMidi());
    this.#find('.down').addEventListener('click', () => this.#shift(-12));
    this.#find('.up').addEventListener('click', () => this.#shift(12));
    this.#find('.volume').addEventListener('input', () => this.#updateVolume());
    this.#find('.gear').addEventListener('click', () => this.#toggleMenu());
    for (const input of this.shadowRoot.querySelectorAll('.menu input[name="labels"]'))
      input.addEventListener('change', () => this.#setPitchLabels(input.value));

    this.#find('.menu input[name="log"]').addEventListener('change', ({ target }) => {
      this.#setLogEnabled(target.checked);
    });
    // On touch screens, the sound can only start at the end of a touch
    for (const type of ['pointerdown', 'pointerup', 'focusin']) {
      this.shadowRoot.addEventListener(type, () => {
        SfizzPlayer.#activate(this);
        if (this.#engine?.context.state === 'suspended')
          this.#engine.context.resume();
      });
    }
    this.#setPitchLabels(this.#defaultPitchLabels);
    this.#setLogEnabled(this.#defaultLogEnabled);
    this.#applyAttributes();

    // The browser takes a header such as <region> for an HTML tag
    if ([...this.querySelectorAll('*')].some((element) => element instanceof HTMLUnknownElement))
      this.#showProblems(['The headers of the SFZ text are lost. Put the text in a <textarea>, or write &lt; instead of <.']);
  }

  disconnectedCallback() {
    // The element may only be moving to another place of the page
    queueMicrotask(() => {
      if (!this.isConnected) {
        SfizzPlayer.#players.delete(this);
        if (SfizzPlayer.#active === this)
          SfizzPlayer.#active = undefined;

        this.stop();
      }
    });
  }

  attributeChangedCallback(name, previous, value) {
    if (!this.#keyboard || previous === value)
      return;

    if (name === 'readonly') {
      this.#find('.editor textarea').readOnly = this.hasAttribute('readonly');
      return;
    }
    if (name === 'keys') {
      this.#redrawKeyboard({ keepStart: Boolean(this.#description) });
      return;
    }
    if (name === 'labels') {
      this.#setPitchLabels(this.#defaultPitchLabels);
      return;
    }
    if (name === 'log') {
      this.#setLogEnabled(this.#defaultLogEnabled);
      return;
    }

    this.stop();
    this.#applyAttributes();
  }

  #applyAttributes() {
    this.#find('.editor').hidden = this.hasAttribute('src');
    this.#find('.editor textarea').readOnly = this.hasAttribute('readonly');
    this.#redrawKeyboard();
  }

  // Pitch labels default to C-only names ("names"): element "labels" attribute
  // takes precedence over <meta name="sfizz-labels">
  get #defaultPitchLabels() {
    return parsePitchLabels(this.getAttribute('labels'))
      || parsePitchLabels(document.querySelector('meta[name="sfizz-labels"]')?.content)
      || 'names';
  }

  #setPitchLabels(style) {
    const resolved = parsePitchLabels(style) ?? 'names';
    const input = this.#find(`.menu input[name="labels"][value="${resolved}"]`);
    if (input)
      input.checked = true;

    this.#keyboard.pitchLabel = PITCH_LABELS[resolved];
    this.#keyboard.refreshLabels();
  }

  #setShowShortcuts(visible) {
    if (!this.#keyboard)
      return;

    this.#keyboard.showShortcuts = visible;
    this.#keyboard.showNames();
  }

  // The region trigger log is off by default: element "log" attribute takes
  // precedence over <meta name="sfizz-log">
  get #defaultLogEnabled() {
    if (this.hasAttribute('log'))
      return parseBooleanOption(this.getAttribute('log'));

    const meta = document.querySelector('meta[name="sfizz-log"]');
    return meta ? parseBooleanOption(meta.content) : false;
  }

  #toggleMenu() {
    if (this.#find('.menu').hidden)
      this.#openMenu();
    else
      this.#closeMenu();
  }

  #openMenu() {
    const menu = this.#find('.menu');
    const gear = this.#find('.gear');
    menu.hidden = false;
    gear.setAttribute('aria-expanded', 'true');
    const onPointerDown = (event) => {
      const path = event.composedPath();
      if (!path.includes(menu) && !path.includes(gear))
        this.#closeMenu();
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape')
        this.#closeMenu();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    this.#menuDismiss = () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }

  #closeMenu() {
    const menu = this.#find('.menu');
    if (menu.hidden)
      return;

    menu.hidden = true;
    this.#find('.gear').setAttribute('aria-expanded', 'false');
    this.#menuDismiss?.();
    this.#menuDismiss = undefined;
  }

  #redrawKeyboard({ keepStart = false } = {}) {
    const keys = this.#description?.keys ?? ALL_KEYS;
    const keyswitches = this.#description?.keyswitches ?? [];
    this.#keyboard.draw(keys, keyswitches, this.#range, { keepStart });
    for (const note of this.#held.keys())
      this.#keyboard.light(note, true);

    if (this.#keyswitch !== undefined)
      this.#keyboard.switchTo(this.#keyswitch);
  }

  // "keys" is the lowest and the highest key to show, such as "36-60"
  get #range() {
    const match = this.getAttribute('keys')?.match(/^\s*(\d+)\s*-\s*(\d+)\s*$/);
    const range = match && match.slice(1).map(Number);
    return range && range[0] < range[1] && range[1] < 128 ? range : undefined;
  }

  // Starting and loading

  /**
   * Start the audio engine and load the instrument.
   *
   * @returns {Promise<void>}
   */
  start() {
    SfizzPlayer.#activate(this);
    if (!this.#starting) {
      const token = {};
      this.#startToken = token;
      this.#starting = this.#startEngine(token).catch((error) => {
        if (this.#startToken === token)
          this.#fail(error);
      });
    }
    return this.#starting;
  }

  #fail(error) {
    this.stop();
    this.#showProblems([error.message]);
    this.dispatchEvent(new CustomEvent('error', { detail: error }));
  }

  #reloadSoon() {
    clearTimeout(this.#reloading);
    const engine = this.#engine;
    if (engine) {
      this.#reloading = setTimeout(() => {
        if (this.#engine === engine) {
          this.#load().catch((error) => {
            if (this.#engine === engine)
              this.#fail(error);
          });
        }
      }, RELOAD_DELAY);
    }
  }

  async #startEngine(token) {
    this.#find('.start').disabled = true;
    this.#showStatus('Loading…');
    const engine = await Engine.create();
    if (!this.isConnected || this.#startToken !== token) {
      engine.close();
      return;
    }

    this.#engine = engine;
    engine.context.resume();
    engine.onvoices = (voices) => { this.#showStatus(`${voices} voice${voices === 1 ? '' : 's'}`); };
    engine.onkeyswitch = (key) => this.#showKeyswitch(key);
    engine.ontrigger = (event) => this.#recordTrigger(event);
    engine.onfail = (error) => {
      if (this.#engine === engine)
        this.#fail(error);
    };
    if (this.#logEnabled)
      engine.setTrace(true);

    this.#updateVolume();

    // A change of the text can cancel the first load; wait for whichever load replaces it
    let loaded = await this.#load();
    while (!loaded) {
      if (this.#engine !== engine)
        return;

      loaded = await this.#loading;
    }

    if (this.#engine !== engine)
      return;

    this.#ready = true;
    this.#find('.start').hidden = true;
    this.#find('.midi').hidden = !midiSupported();
    // Play the key which started the player
    for (const [note, { velocity, sources }] of this.#held) {
      engine.noteOn(note, velocity);
      if (sources.size === 0)
        setTimeout(() => this.release(note), 300);
    }

    if (await midiAllowed() && this.#engine === engine)
      this.#connectMidi();
  }

  /**
   * Stop the audio engine and release its resources.
   */
  stop() {
    clearTimeout(this.#reloading);
    this.#closeMenu();
    this.#disconnectMidi?.();
    this.#disconnectMidi = undefined;
    this.#engine?.close();
    this.#engine = undefined;
    this.#startToken = undefined;
    this.#starting = undefined;
    this.#loading = undefined;
    this.#description = undefined;
    this.#ready = false;
    for (const note of this.#held.keys())
      this.#keyboard?.light(note, false);

    this.#held.clear();
    this.#sliders.clear();
    this.#find('.controls').hidden = true;
    this.#find('progress').hidden = true;
    this.#find('.start').hidden = false;
    this.#find('.start').disabled = false;
    this.#showKeyswitch(undefined, { emit: false });
    this.#showStatus('');
    this.#showProblems([]);
    this.#clearLog();
  }

  // The base URL for samples: the element's own "base" attribute, then the
  // site-wide <meta name="sfizz-base"> tag, then the folder of the page
  get #base() {
    return this.getAttribute('base')?.trim()
      || document.querySelector('meta[name="sfizz-base"]')?.content.trim()
      || '.';
  }

  // Returns false if another load replaced this one
  #load() {
    const engine = this.#engine;
    const src = this.getAttribute('src');
    const bar = this.#find('progress');
    const task = (async () => {
      try {
        const url = src === null
          ? new URL('inline.sfz', folderUrl(this.#base))
          : downloadUrl(src);
        const description = await engine.load(url, {
          text: src === null ? this.#editor.text : undefined,
          keepFiles: src === null,
          onprogress: ({ files, total, bytes }) => {
            bar.hidden = false;
            bar.max = total;
            bar.value = files;
            this.#showStatus(`Loading ${files}/${total} files, ${megabytes(bytes)}`);
          },
        });
        if (this.#engine !== engine)
          return false;

        this.#showInstrument(description);
        return true;
      } catch (error) {
        if (error.name === 'AbortError')
          return false;

        throw error;
      } finally {
        if (this.#engine === engine)
          bar.hidden = true;
      }
    })();
    this.#loading = task;
    return task;
  }

  #showInstrument(description) {
    const { loaded, regions, keyswitch, controls, unknownOpcodes, missing } = description;
    const keepStart = Boolean(this.#description);
    this.#description = description;
    this.#redrawKeyboard({ keepStart });
    this.#showKeyswitch(keyswitch, { emit: false });
    this.#showControls(controls);
    this.#showStatus(`${regions} region${regions === 1 ? '' : 's'}`);
    this.#clearLog();

    const problems = [];
    if (!loaded || regions === 0)
      problems.push('There is nothing to play.');

    if (missing.length)
      problems.push(`Could not download ${missing.length} file${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}`);

    if (unknownOpcodes.length)
      problems.push(`Opcodes that sfizz does not know: ${unknownOpcodes.join(', ')}`);

    this.#showProblems(problems);
    this.dispatchEvent(new CustomEvent('load', { detail: description }));
  }

  #showControls(controls) {
    // The numbers from 128 are for the player itself, such as the velocity,
    // unless the instrument names them
    const shown = controls.filter(({ cc, label }) => (cc < 128 || label) && this.#mentions(cc));
    const container = this.#find('.controls');
    container.replaceChildren();
    container.hidden = shown.length === 0;
    this.#sliders.clear();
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
        this.#engine?.cc(cc, position);
      };
      slider.addEventListener('input', () => set(slider.valueAsNumber));
      slider.addEventListener('dblclick', () => {
        if (initial !== undefined)
          set(initial);
      });
      show(value);
      row.append(name, slider, number);
      container.append(row);
      this.#sliders.set(cc, show);
    }
  }

  // sfizz always has a volume and a pan, which would distract from an example
  // that does not use them
  #mentions(cc) {
    return this.hasAttribute('src') || ![7, 10].includes(cc)
      || new RegExp(`cc${cc}(?!\\d)`, 'i').test(this.#editor.text);
  }

  #showKeyswitch(key, { emit = true } = {}) {
    const changed = key !== this.#keyswitch;
    this.#keyswitch = key;
    const name = this.#keyboard?.switchTo(key);
    this.#find('.keyswitch').textContent = name ? `Keyswitch: ${name}` : '';
    if (emit && changed && key !== undefined)
      this.dispatchEvent(new CustomEvent('keyswitch', { detail: { key, name } }));
  }

  #showStatus(text) {
    this.#find('.status').textContent = text;
  }

  #showProblems(problems) {
    const list = this.#find('.problems');
    list.hidden = problems.length === 0;
    list.replaceChildren(...problems.map((problem) => {
      const item = document.createElement('li');
      item.textContent = problem;
      return item;
    }));
  }

  #setLogEnabled(enabled) {
    this.#logEnabled = Boolean(enabled);
    this.#find('.menu input[name="log"]').checked = this.#logEnabled;
    this.#find('.log').hidden = !this.#logEnabled;
    this.#engine?.setTrace(this.#logEnabled);
    if (!this.#logEnabled)
      this.#clearLog();
    else
      this.#renderLog();
  }

  #clearLog() {
    this.#logHistory = [];
    this.#logExpanded = false;
    this.#openOpcodeIds.clear();
    this.#renderLog();
  }

  #recordTrigger(event) {
    if (!this.#logEnabled || !event.regions?.length)
      return;

    this.#logHistory.unshift({ id: this.#nextLogId++, ...event });
    if (this.#logHistory.length > MAX_LOG_ENTRIES) {
      for (const removed of this.#logHistory.splice(MAX_LOG_ENTRIES))
        this.#openOpcodeIds.delete(removed.id);
    }
    this.#renderLog();
    this.dispatchEvent(new CustomEvent('trigger', { detail: event }));
  }

  #renderLog() {
    const container = this.#find('.log');
    if (!this.#logEnabled)
      return;

    if (this.#logHistory.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'log-empty';
      empty.textContent = 'Play a key to log triggered regions';
      container.replaceChildren(empty);
      return;
    }

    const visible = this.#logExpanded ? this.#logHistory : this.#logHistory.slice(0, 1);
    const hasHistory = this.#logHistory.length > 1;
    const nodes = visible.map((entry, idx) => {
      const wrap = document.createElement('div');
      wrap.className = 'log-entry';

      const row = document.createElement('div');
      row.className = 'log-row';

      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'log-main';
      const isOpen = this.#openOpcodeIds.has(entry.id);
      main.setAttribute('aria-expanded', String(isOpen));
      main.title = isOpen ? 'Hide region opcodes' : 'Show region opcodes';
      main.addEventListener('click', () => {
        if (this.#openOpcodeIds.has(entry.id))
          this.#openOpcodeIds.delete(entry.id);
        else
          this.#openOpcodeIds.add(entry.id);

        this.#renderLog();
      });

      const meta = document.createElement('span');
      meta.className = 'log-meta';
      const noteEl = document.createElement('span');
      noteEl.className = 'log-meta-note';
      noteEl.textContent = noteName(entry.note);
      meta.append(noteEl);
      if (entry.trigger === 'note-on') {
        meta.append(`v${Math.round(entry.velocity * 127)}`);
      } else {
        const tag = document.createElement('span');
        tag.className = 'log-meta-tag';
        tag.textContent = entry.trigger === 'release' ? 'rel' : 'cc';
        meta.append(tag);
      }
      main.append(meta);

      const first = entry.regions[0];
      const sampleEl = document.createElement('span');
      sampleEl.className = 'log-sample';
      sampleEl.textContent = sampleBasename(first.sample) || `region #${first.index}`;
      if (first.sample)
        sampleEl.title = first.sample;
      main.append(sampleEl);

      if (entry.regions.length > 1) {
        const extra = document.createElement('span');
        extra.className = 'log-tag';
        extra.textContent = `+${entry.regions.length - 1}`;
        main.append(extra);
      }

      const idEl = document.createElement('span');
      idEl.className = 'log-id';
      idEl.textContent = `#${first.index}`;
      main.append(idEl, createInfoIcon());
      row.append(main);

      if (hasHistory) {
        const slot = document.createElement('span');
        slot.className = 'log-action-slot';
        if (idx === 0) {
          const toggle = document.createElement('button');
          toggle.type = 'button';
          toggle.className = 'log-toggle';
          toggle.setAttribute('aria-expanded', String(this.#logExpanded));
          toggle.setAttribute('aria-label', this.#logExpanded ? 'Collapse trigger history' : 'Expand trigger history');
          toggle.textContent = this.#logExpanded
            ? `${this.#logHistory.length} ▴`
            : `+${this.#logHistory.length - 1} ▾`;
          toggle.addEventListener('click', () => {
            this.#logExpanded = !this.#logExpanded;
            this.#renderLog();
          });
          slot.append(toggle);
        }
        row.append(slot);
      }

      wrap.append(row);

      if (isOpen) {
        const pre = document.createElement('pre');
        pre.className = 'log-opcodes';
        const lines = entry.regions.map((region) => region.opcodes || `<region> sample=${region.sample}`).join('\n');
        pre.append(...highlight(lines));
        wrap.append(pre);
      }

      return wrap;
    });

    container.replaceChildren(...nodes);
  }

  // Playing

  #updateVolume() {
    // Closer to how loud it sounds than a linear gain
    if (this.#engine)
      this.#engine.volume.gain.value = this.#find('.volume').valueAsNumber ** 2;
  }

  /**
   * Press a key (starts the player if it is not running yet).
   *
   * @param {number} note MIDI note number (0–127)
   * @param {number} [velocity=0.8] normalized velocity (0–1)
   * @param {string} [source='api'] identifier for matching release calls
   */
  press(note, velocity = 0.8, source = 'api') {
    if (note < 0 || note > 127)
      return;

    const { sources } = this.#held.get(note) ?? { sources: new Set() };
    sources.add(source);
    this.#held.set(note, { velocity, sources });
    this.#keyboard?.light(note, true);
    if (this.#ready)
      this.#engine.noteOn(note, velocity);
    else
      this.start();
  }

  /**
   * Release a key pressed with the matching `source`.
   *
   * @param {number} note MIDI note number (0–127)
   * @param {string} [source='api']
   * @param {number} [velocity=0] normalized release velocity (0–1)
   */
  release(note, source = 'api', velocity = 0) {
    const sources = this.#held.get(note)?.sources;
    if (!sources)
      return;

    sources.delete(source);
    // While the player starts, the note waits for it
    if (sources.size > 0 || !this.#ready)
      return;

    this.#held.delete(note);
    this.#keyboard?.light(note, false);
    this.#engine?.noteOff(note, velocity);
  }

  // Release the notes of the sources whose name starts with a prefix
  #releaseHeld(prefix = '', { force = false } = {}) {
    for (const [note, { sources }] of [...this.#held]) {
      for (const source of [...sources].filter((name) => name.startsWith(prefix)))
        this.release(note, source);

      if (force && sources.size === 0) {
        this.#held.delete(note);
        this.#keyboard?.light(note, false);
      }
    }
  }

  #shift(semitones) {
    this.#releaseHeld('key');
    this.#keyboard.moveTo(this.#keyboard.start + semitones);
  }

  #keyDown(code) {
    const offset = offsetOfKey(code);
    if (offset < 0)
      return false;

    this.press(this.#keyboard.start + offset, this.#find('.velocity').valueAsNumber, `key${code}`);
    return true;
  }

  #keyUp(code) {
    for (const [note, { sources }] of this.#held) {
      if (sources.has(`key${code}`))
        this.release(note, `key${code}`);
    }
  }

  async #connectMidi() {
    const button = this.#find('.midi');
    const engine = this.#engine;
    this.#disconnectMidi?.();
    this.#disconnectMidi = undefined;
    try {
      const disconnect = await connectMidi(SfizzPlayer.#receiveMidi, (names) => {
        button.textContent = names.length ? `MIDI: ${names.join(', ')}` : 'MIDI: no device';
      });
      if (!this.isConnected || this.#engine !== engine)
        disconnect();
      else
        this.#disconnectMidi = disconnect;
    } catch {
      button.textContent = 'MIDI is blocked';
    }
  }

  /**
   * Handle a raw MIDI message byte array (e.g. `[0x90, 60, 100]`).
   *
   * @param {ArrayLike<number>} message
   */
  receiveMidi([status, first, second]) {
    if (!this.#engine)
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
        this.#engine.polyAftertouch(first, value);
        break;
      case 0xb0:
        this.#engine.cc(first, value);
        this.#sliders.get(first)?.(value);
        if (first === 120 || first === 123)
          this.#releaseHeld('midi');
        break;
      case 0xd0:
        this.#engine.aftertouch(first / 127);
        break;
      case 0xe0:
        this.#engine.pitchWheel(Math.max(-1, ((second << 7) + first - 8192) / 8191));
        break;
    }
  }
}

/**
 * Turn Markdown code blocks with the language "sfz-play" inside `root` into
 * `<sfizz-player>` elements. Useful to call again after client-side navigation.
 *
 * @param {ParentNode} [root=document]
 * @param {object} [options]
 * @param {string} [options.base] Base URL for sample files, applied to every created player
 * @param {string} [options.keys] Key range to show, such as "36-60"
 * @param {'names' | 'numbers'} [options.labels] Pitch labels on the keyboard
 * @param {boolean} [options.log] Show the triggered-region log strip below the keyboard
 * @param {boolean} [options.readonly] Prevent changes to the SFZ text
 */
export function upgradeCodeBlocks(root = document, { base, keys, labels, log, readonly } = {}) {
  const selector = 'pre > code.language-sfz-play, pre.language-sfz-play > code, .language-sfz-play pre > code';
  for (const code of root.querySelectorAll(selector)) {
    const wrapper = code.closest('.language-sfz-play');
    const container = wrapper?.matches('div, figure') ? wrapper : code.parentElement;
    if (!container?.isConnected)
      continue;

    const player = document.createElement('sfizz-player');
    if (base)
      player.setAttribute('base', base);
    if (keys)
      player.setAttribute('keys', keys);
    if (labels)
      player.setAttribute('labels', labels);
    if (log === true)
      player.setAttribute('log', '');
    else if (log === false)
      player.setAttribute('log', 'false');
    if (readonly)
      player.setAttribute('readonly', '');
    player.textContent = code.textContent;
    container.replaceWith(player);
  }
}

if (!customElements.get('sfizz-player')) {
  customElements.define('sfizz-player', SfizzPlayer);
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', () => upgradeCodeBlocks(), { once: true });
  else
    queueMicrotask(() => upgradeCodeBlocks());
}

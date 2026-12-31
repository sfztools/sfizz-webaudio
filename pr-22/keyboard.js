// SPDX-License-Identifier: MIT

// The piano keyboard of the player, and the computer keys which play it.

const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

// The places of the computer keys, with their names on a US keyboard
const COMPUTER_KEYS = [
  ['KeyZ', 'Z'], ['KeyS', 'S'], ['KeyX', 'X'], ['KeyD', 'D'], ['KeyC', 'C'], ['KeyV', 'V'],
  ['KeyG', 'G'], ['KeyB', 'B'], ['KeyH', 'H'], ['KeyN', 'N'], ['KeyJ', 'J'], ['KeyM', 'M'],
  ['KeyQ', 'Q'], ['Digit2', '2'], ['KeyW', 'W'], ['Digit3', '3'], ['KeyE', 'E'], ['KeyR', 'R'],
  ['Digit5', '5'], ['KeyT', 'T'], ['Digit6', '6'], ['KeyY', 'Y'], ['Digit7', '7'], ['KeyU', 'U'],
  ['KeyI', 'I'],
];

const isBlack = (note) => NAMES[note % 12].length > 1;
export const noteName = (note) => `${NAMES[note % 12]}${Math.floor(note / 12) - 1}`;

/**
 * The offset from the first computer key, or -1 for a key that does not play.
 */
export const offsetOfKey = (code) => COMPUTER_KEYS.findIndex(([keyCode]) => keyCode === code);

/**
 * The names of the computer keys on the keyboard of the user, where the browser
 * can tell.
 */
async function computerKeyNames() {
  const layout = await navigator.keyboard?.getLayoutMap?.().catch(() => undefined);
  return COMPUTER_KEYS.map(([code, name]) => layout?.get(code)?.toUpperCase() ?? name);
}

export class Keyboard {
  /**
   * @param {HTMLElement} element
   * @param {(note: number, velocity: number, source: string) => void} press
   * @param {(note: number, source: string) => void} release
   */
  constructor(element, press, release) {
    this.element = element;
    this.keys = new Map();
    this.switches = new Map();
    this.start = 60; // The note of the first computer key
    this.showShortcuts = true;
    this.centerShortcuts = false;
    this.minOctaves = 2; // Octaves shown at least when the instrument is narrow
    this.padding = null;
    this.octaveLabel = noteName; // Text above each C, or a falsy value to hide them
    this.pitchLabel = (note) => note % 12 === 0 && typeof this.octaveLabel === 'function' ? this.octaveLabel(note) : '';
    this.names = COMPUTER_KEYS.map(([, name]) => name);
    this.pointers = new Map();
    this.press = press;
    this.release = release;
    computerKeyNames().then((names) => {
      this.names = names;
      this.showNames();
    });

    element.addEventListener('pointerdown', (event) => {
      if (event.button !== 0)
        return;

      // The pointer moves from key to key
      event.target.releasePointerCapture?.(event.pointerId);
      this.movePointer(event);
    });
    element.addEventListener('pointermove', (event) => {
      if (this.pointers.has(event.pointerId))
        this.movePointer(event);
    });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave'])
      element.addEventListener(type, (event) => this.liftPointer(event.pointerId));
  }

  movePointer(event) {
    const key = this.element.getRootNode().elementFromPoint(event.clientX, event.clientY)?.closest('[data-note]');
    const note = key ? Number(key.dataset.note) : undefined;
    const previous = this.pointers.get(event.pointerId);
    if (this.pointers.has(event.pointerId) && note === previous)
      return;

    const source = `pointer${event.pointerId}`;
    if (previous !== undefined)
      this.release(previous, source);

    this.pointers.set(event.pointerId, note);
    if (note !== undefined) {
      // Louder towards the bottom of the key, spanning the full MIDI velocity range
      const { top, height } = key.getBoundingClientRect();
      const velocity = Math.min(1, Math.max(1 / 127, (event.clientY - top - 0.05 * height) / (0.85 * height)));
      this.press(note, velocity, source);
    }
  }

  liftPointer(id) {
    const note = this.pointers.get(id);
    this.pointers.delete(id);
    if (note !== undefined)
      this.release(note, `pointer${id}`);
  }

  /**
   * Draw the keys.
   *
   * @param {{ key: number, label?: string }[]} playable the keys which make a sound
   * @param {{ key: number, label?: string }[]} keyswitches
   * @param {[number, number]} [range] the keys to show, chosen from the others if missing
   * @param {{ keepStart?: boolean }} [options]
   */
  draw(playable, keyswitches, range, { keepStart = false } = {}) {
    const sounding = new Map(playable.map(({ key, label }) => [key, label]));
    this.switches = new Map(keyswitches.map(({ key, label }) => [key, label]));
    const [low, high] = range ?? Keyboard.chooseRange([...sounding.keys()], [...this.switches.keys()], this.minOctaves, this.padding);

    this.low = isBlack(low) ? low - 1 : low;
    this.high = isBlack(high) ? high + 1 : high;
    this.keys.clear();
    this.element.replaceChildren();
    for (let note = this.low; note <= this.high; note++) {
      const key = document.createElement('div');
      key.dataset.note = note;
      key.className = isBlack(note) ? 'key black' : 'key white';
      key.classList.toggle('silent', !sounding.has(note) && !this.switches.has(note));
      key.classList.toggle('switch', this.switches.has(note));
      const label = this.switches.get(note) || sounding.get(note);
      key.title = label ? `${noteName(note)}: ${label}` : noteName(note);

      const text = document.createElement('span');
      text.className = 'label';
      text.textContent = label ?? '';
      const shortcut = document.createElement('kbd');
      key.append(text, shortcut);
      // The black keys are inside of the white ones on their left
      (isBlack(note) ? this.element.lastElementChild : this.element).append(key);
      this.keys.set(note, { key, shortcut });
    }
    this.refreshLabels();

    if (keepStart) {
      this.showNames();
    } else if (this.centerShortcuts) {
      this.moveTo(this.centeredStart([...sounding.keys()]), { center: true });
    } else {
      this.moveTo(this.bestStart([...sounding.keys()]));
    }
  }

  static chooseRange(keys, keyswitches = [], minOctaves = 2, padding = null) {
    const all = [...keys, ...keyswitches];
    if (all.length === 0)
      return [36, 96];

    const low = Math.min(...all);
    const high = Math.max(...all);
    if (padding !== null) {
      const first = 12 * Math.floor(low / 12);
      const last = 12 * Math.ceil((high + 1) / 12) - 1;
      const pad = 24 * Math.max(0, padding);
      const minimum = 12 * Math.max(0, minOctaves);
      const span = Math.min(127, Math.round(Math.max(last - first, minimum - pad) + pad));
      const middle = (first + last) / 2;
      const latest = 12 * Math.floor((127 - span) / 12);
      const start = Math.max(0, Math.min(latest, Math.round((middle - span / 2) / 12) * 12));
      const end = Math.min(127, Math.max(last, start + span));
      return [start, end];
    }

    if (high - low > 72) {
      if (keyswitches.length === 0)
        return [36, 96];

      const switchLow = Math.min(...keyswitches);
      const switchHigh = Math.max(...keyswitches);
      return [
        switchLow < 36 ? 12 * Math.floor(switchLow / 12) : 36,
        switchHigh > 96 ? Math.min(127, 12 * Math.ceil((switchHigh + 1) / 12) - 1) : 96,
      ];
    }

    // Whole octaves, and enough of them to keep the keys narrow
    const first = 12 * Math.floor(low / 12);
    const last = Math.max(first + 12 * minOctaves, 12 * Math.ceil((high + 1) / 12) - 1);
    return [first, Math.min(127, last)];
  }

  // The octave from which the computer keys play the most notes, near the middle C
  bestStart(notes) {
    const count = (start) => notes.filter((note) => note >= start && note < start + COMPUTER_KEYS.length
      && note >= this.low && note <= this.high).length;
    const starts = Array.from({ length: 10 }, (_, octave) => 12 * octave);
    return starts.reduce((best, start) => {
      const gain = count(start) - count(best);
      return gain > 0 || (gain === 0 && Math.abs(start - 60) < Math.abs(best - 60)) ? start : best;
    });
  }

  centeredStart(notes) {
    const count = (start) => notes.filter((note) => note >= start && note < start + COMPUTER_KEYS.length
      && note >= this.low && note <= this.high).length;
    const starts = Array.from({ length: 10 }, (_, octave) => 12 * octave);
    const middle = (this.low + this.high) / 2;
    return starts.reduce((best, start) => {
      const gain = count(start) - count(best);
      if (gain !== 0)
        return gain > 0 ? start : best;
      const inside = start >= this.low && start + COMPUTER_KEYS.length - 1 <= this.high;
      const bestInside = best >= this.low && best + COMPUTER_KEYS.length - 1 <= this.high;
      if (inside !== bestInside)
        return inside ? start : best;
      const distance = Math.abs(start + (COMPUTER_KEYS.length - 1) / 2 - middle);
      const bestDistance = Math.abs(best + (COMPUTER_KEYS.length - 1) / 2 - middle);
      return distance < bestDistance ? start : best;
    });
  }

  /**
   * Set the note of the first computer key.
   */
  moveTo(start, { center = false } = {}) {
    this.start = Math.min(108, Math.max(0, start));
    this.showNames();
    // Only scroll the keyboard, and not the page
    const key = this.keys.get(this.start)?.key;
    if (key) {
      let left = key.offsetLeft;
      if (center) {
        const last = this.keys.get(Math.min(this.high, this.start + COMPUTER_KEYS.length - 1))?.key;
        if (last) {
          const board = this.element.getBoundingClientRect();
          const firstBounds = key.getBoundingClientRect();
          const lastBounds = last.getBoundingClientRect();
          left = (firstBounds.left - board.left + lastBounds.right - board.left) / 2
            + this.element.scrollLeft - this.element.clientWidth / 2;
        }
      }
      this.element.scrollTo({ left });
    }
  }

  showNames() {
    for (const [note, { shortcut }] of this.keys) {
      shortcut.hidden = !this.showShortcuts;
      shortcut.textContent = this.names[note - this.start] ?? '';
    }
  }

  /**
   * Update the pitch labels from `pitchLabel`, without redrawing the keys.
   */
  refreshLabels() {
    for (const [note, { key }] of this.keys) {
      let octave = key.querySelector(':scope > .octave');
      const text = typeof this.pitchLabel === 'function' ? this.pitchLabel(note) : '';
      if (!text) {
        octave?.remove();
        continue;
      }
      if (!octave) {
        octave = document.createElement('span');
        octave.className = 'octave';
        key.append(octave);
      }
      octave.classList.toggle('right', !isBlack(note) && note > 0 && note < 127
        && isBlack(note - 1) && !isBlack(note + 1));
      octave.textContent = text;
    }
  }

  /**
   * Mark the current keyswitch, and return its name, or undefined if there is none.
   */
  switchTo(note) {
    for (const [other, { key }] of this.keys)
      key.classList.toggle('current', other === note && this.switches.has(note));

    return this.switches.has(note) ? this.switches.get(note) || noteName(note) : undefined;
  }

  light(note, on) {
    this.keys.get(note)?.key.classList.toggle('on', on);
  }
}

// SPDX-License-Identifier: MIT

// Runs sfizz on the audio thread. The page sends { id, method, args } messages;
// those with an id get an answer.

import createSfizz from './sfizz.js';

const BLOCK_SIZE = 128;
const TRIGGER_TYPES = ['note-on', 'release', 'cc'];

// The audio thread has no clock in most browsers, and sfizz reads it
globalThis.performance ??= { now: () => currentTime * 1000 };

class SfizzProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.voices = 0;
    this.tracing = false;
    this.closed = false;
    this.ready = this.start(processorOptions.wasm);
    // Avoid unhandled rejections if startup fails before any message arrives
    this.ready.catch(() => {});
    this.port.onmessage = ({ data }) => this.receive(data);
  }

  async start(wasm) {
    this.sfizz = await createSfizz({ wasmBinary: new Uint8Array(wasm) });
    this.sfizz._engine_create(sampleRate);
    this.output = [0, 1].map((channel) => this.sfizz._engine_output(channel) / Float32Array.BYTES_PER_ELEMENT);
    this.running = true;
  }

  async receive({ id, method, args }) {
    if (method === 'close') {
      this.closed = true;
      return;
    }

    try {
      await this.ready;
      const result = this[method](...args);
      if (id !== undefined)
        this.port.postMessage({ id, result });
    } catch (error) {
      this.port.postMessage({ id, error: error?.message ?? String(error) });
    }
  }

  // Call a function of engine.cpp which returns a list
  list(name) {
    return this.sfizz.ccall(name, 'string').split('\n').filter(Boolean);
  }

  // Loading

  add(path, data) {
    const { sfizz } = this;
    const bytes = new Uint8Array(data);
    const pointer = sfizz._malloc(bytes.length || 1);
    if (!pointer)
      throw new Error('Not enough memory for the samples');

    try {
      sfizz.HEAPU8.set(bytes, pointer);
      sfizz.ccall('engine_add_file', null, ['string', 'number', 'number'], [path, pointer, bytes.length]);
    } finally {
      sfizz._free(pointer);
    }
  }

  remove(paths) {
    for (const path of paths)
      this.sfizz.ccall('engine_remove_file', null, ['string'], [path]);
  }

  // Returns the files that were missing. The instrument is only complete without any.
  load(path) {
    this.loaded = this.sfizz.ccall('engine_load', 'boolean', ['string'], [path]);
    return this.list('engine_missing_files');
  }

  // The reply of sfizz to an OSC message, or undefined
  query(path) {
    const reply = this.sfizz.ccall('engine_query', 'string', ['string'], [path]);
    const value = reply.slice(1);
    switch (reply[0]) {
      case 's': return value;
      case 'i':
      case 'f': return Number(value);
      case 'b': return value.split(' ').filter(Boolean).map(Number);
      default: return undefined;
    }
  }

  describe() {
    const keys = this.query('/key/slots') ?? [];
    const keyswitches = this.query('/sw/last/slots') ?? [];
    this.keyswitch = this.query('/sw/last/current');
    return {
      loaded: this.loaded,
      regions: this.sfizz._engine_num_regions(),
      unknownOpcodes: this.list('engine_unknown_opcodes'),
      keys: keys.map((key) => ({ key, label: this.query(`/key${key}/label`) })),
      keyswitches: keyswitches.map((key) => ({ key, label: this.query(`/sw/last/${key}/label`) })),
      keyswitch: this.keyswitch,
      controls: (this.query('/cc/slots') ?? []).map((cc) => ({
        cc,
        label: this.query(`/cc${cc}/label`),
        value: this.query(`/cc${cc}/value`),
        default: this.query(`/cc${cc}/default`),
      })),
    };
  }

  // Playing

  setTrace(enabled) {
    this.tracing = Boolean(enabled);
    this.sfizz._engine_set_trace(this.tracing);
  }

  flushTriggers() {
    if (!this.tracing || this.sfizz._engine_num_triggers() === 0)
      return;

    const triggers = [];
    for (const line of this.list('engine_take_triggers')) {
      const [regionText, noteText, velocityText, typeText] = line.split('\t');
      const index = Number(regionText);
      const note = Number(noteText);
      const velocity = Number(velocityText);
      const trigger = TRIGGER_TYPES[Number(typeText)] ?? 'note-on';
      const sample = this.query(`/region${index}/sample`) ?? '';
      const opcodes = this.sfizz.ccall('engine_region_opcodes', 'string', ['number'], [index]);
      const last = triggers.at(-1);
      if (last && last.note === note && last.velocity === velocity && last.trigger === trigger)
        last.regions.push({ index, sample, opcodes });
      else
        triggers.push({ note, velocity, trigger, regions: [{ index, sample, opcodes }] });
    }
    if (triggers.length)
      this.port.postMessage({ triggers });
  }

  noteOn(note, velocity) {
    this.sfizz._engine_note_on(note, velocity);
    const keyswitch = this.query('/sw/last/current');
    if (keyswitch !== this.keyswitch) {
      this.keyswitch = keyswitch;
      this.port.postMessage({ keyswitch });
    }
    this.flushTriggers();
  }

  noteOff(note, velocity) {
    this.sfizz._engine_note_off(note, velocity);
    this.flushTriggers();
  }

  cc(cc, value) {
    this.sfizz._engine_cc(cc, value);
    this.flushTriggers();
  }

  pitchWheel(value) { this.sfizz._engine_pitch_wheel(value); }
  aftertouch(value) { this.sfizz._engine_aftertouch(value); }
  polyAftertouch(note, value) { this.sfizz._engine_poly_aftertouch(note, value); }

  process(inputs, [output]) {
    if (this.closed)
      return false;

    if (!this.running)
      return true;

    this.sfizz._engine_render();
    for (let index = 0; index < output.length; index++) {
      const start = this.output[index];
      output[index].set(this.sfizz.HEAPF32.subarray(start, start + BLOCK_SIZE));
    }

    const voices = this.sfizz._engine_num_voices();
    if (voices !== this.voices) {
      this.voices = voices;
      this.port.postMessage({ voices });
    }
    this.flushTriggers();
    return true;
  }
}

registerProcessor('sfizz', SfizzProcessor);

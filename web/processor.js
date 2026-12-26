// SPDX-License-Identifier: MIT

// Runs sfizz on the audio thread. The page sends { id, method, args } messages;
// those with an id get an answer.

import createSfizz from './sfizz.js';

const BLOCK_SIZE = 128;

// The audio thread has no clock in most browsers, and sfizz reads it
globalThis.performance ??= { now: () => currentTime * 1000 };

class SfizzProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.voices = 0;
    this.closed = false;
    this.ready = this.start(processorOptions.wasm);
    this.port.onmessage = ({ data }) => this.receive(data);
  }

  async start(wasm) {
    this.sfizz = await createSfizz({
      // There is no fetch() here, so the page sends the bytes
      instantiateWasm: (imports, done) => {
        const module = new WebAssembly.Module(wasm);
        done(new WebAssembly.Instance(module, imports), module);
        return {};
      },
    });
    this.sfizz._engine_create(sampleRate);
    this.output = [0, 1].map((channel) => this.sfizz._engine_output(channel));
    this.running = true;
  }

  async receive({ id, method, args }) {
    try {
      await this.ready;
      const result = this[method](...args);
      if (id !== undefined)
        this.port.postMessage({ id, result });
    } catch (error) {
      this.port.postMessage({ id, error: String(error) });
    }
  }

  // Call a function of engine.cpp which returns a list
  list(name, separator) {
    return this.sfizz.ccall(name, 'string').split(separator).filter(Boolean);
  }

  // Loading

  write(path, data) {
    const { sfizz } = this;
    const bytes = new Uint8Array(data);
    const pointer = sfizz._malloc(bytes.length || 1);
    if (!pointer)
      throw new Error('Not enough memory for the samples');

    sfizz.HEAPU8.set(bytes, pointer);
    const written = sfizz.ccall('engine_write_file', 'boolean',
      ['string', 'number', 'number'], [path, pointer, bytes.length]);
    sfizz._free(pointer);
    if (!written)
      throw new Error(`Could not store ${path}`);
  }

  remove(paths) {
    for (const path of paths)
      this.sfizz.ccall('engine_remove_file', null, ['string'], [path]);
  }

  // Returns the files that were missing. The instrument is only complete without any.
  load(path) {
    this.loaded = this.sfizz.ccall('engine_load', 'boolean', ['string'], [path]);
    return this.list('engine_missing_files', '\n');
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
      unknownOpcodes: this.list('engine_unknown_opcodes', ','),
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

  noteOn(note, velocity) {
    this.sfizz._engine_note_on(note, velocity);
    const keyswitch = this.query('/sw/last/current');
    if (keyswitch !== this.keyswitch) {
      this.keyswitch = keyswitch;
      this.port.postMessage({ keyswitch });
    }
  }

  noteOff(note, velocity) { this.sfizz._engine_note_off(note, velocity); }
  cc(cc, value) { this.sfizz._engine_cc(cc, value); }
  pitchWheel(value) { this.sfizz._engine_pitch_wheel(value); }
  aftertouch(value) { this.sfizz._engine_aftertouch(value); }
  polyAftertouch(note, value) { this.sfizz._engine_poly_aftertouch(note, value); }
  close() { this.closed = true; }

  process(inputs, [output]) {
    if (this.closed)
      return false;

    if (!this.running)
      return true;

    this.sfizz._engine_render();
    output.forEach((channel, index) => {
      const start = this.output[index] / Float32Array.BYTES_PER_ELEMENT;
      channel.set(this.sfizz.HEAPF32.subarray(start, start + BLOCK_SIZE));
    });

    const voices = this.sfizz._engine_num_voices();
    if (voices !== this.voices) {
      this.voices = voices;
      this.port.postMessage({ voices });
    }
    return true;
  }
}

registerProcessor('sfizz', SfizzProcessor);

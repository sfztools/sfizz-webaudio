// SPDX-License-Identifier: MIT

// Plays SFZ instruments in the page, and downloads the files that they need.

const PARALLEL_DOWNLOADS = 8;

let wasmPromise;
let sharedContext; // Default audio context shared by all players of the page
const workletModules = new WeakMap();

function getWasm() {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const response = await fetch(new URL('sfizz.wasm', import.meta.url));
      if (!response.ok)
        throw new Error(`Could not download sfizz (${response.status})`);

      return response.arrayBuffer();
    })();
    wasmPromise.catch(() => { wasmPromise = undefined; });
  }
  return wasmPromise;
}

function registerWorklet(context) {
  let loaded = workletModules.get(context);
  if (!loaded) {
    loaded = context.audioWorklet.addModule(new URL('processor.js', import.meta.url));
    loaded.catch(() => { workletModules.delete(context); });
    workletModules.set(context, loaded);
  }
  return loaded;
}

/**
 * The address to download, for the address of a file or a folder that is shown on GitHub.
 *
 * @param {string | URL} address
 * @returns {URL}
 */
export function downloadUrl(address) {
  const url = new URL(address, globalThis.document?.baseURI);
  const match = url.hostname === 'github.com'
    && url.pathname.match(/^\/([^/]+\/[^/]+)\/(?:blob|raw|tree)\/(.+)$/);
  return match ? new URL(`https://raw.githubusercontent.com/${match[1]}/${match[2]}`) : url;
}

/**
 * The same for a folder, with the "/" that the addresses inside of it need.
 *
 * @param {string | URL} address
 * @returns {URL}
 */
export function folderUrl(address) {
  const url = downloadUrl(address);
  if (!url.pathname.endsWith('/'))
    url.pathname += '/';

  return url;
}

// The files of sfizz are at /host/folder/file, so that "../" works in the SFZ files
// without allowing paths to cross into another host

function pathOfUrl(url) {
  return `/${url.host}${decodeURIComponent(url.pathname)}`;
}

function urlOfPath(path, url) {
  const prefix = `/${url.host}/`;
  if (!path.startsWith(prefix))
    return null;

  const parts = path.slice(prefix.length).split('/');
  return `${url.origin}/${parts.map(encodeURIComponent).join('/')}`;
}

/**
 * @typedef {{ key: number, label: string | undefined }} KeyInfo
 * @typedef {{ cc: number, label: string | undefined, value: number, default: number }} ControlInfo
 * @typedef {{ index: number, sample: string, opcodes: string }} TriggeredRegion
 * @typedef {{
 *   note: number,
 *   velocity: number,
 *   trigger: 'note-on' | 'release' | 'cc',
 *   regions: TriggeredRegion[],
 * }} TriggerEvent
 * @typedef {{
 *   loaded: boolean,
 *   regions: number,
 *   unknownOpcodes: string[],
 *   keys: KeyInfo[],
 *   keyswitches: KeyInfo[],
 *   keyswitch: number | undefined,
 *   controls: ControlInfo[],
 *   missing: string[],
 * }} InstrumentDescription
 * @typedef {{ files: number, total: number, bytes: number }} LoadProgress
 * @typedef {{
 *   text?: string,
 *   keepFiles?: boolean,
 *   onprogress?: (progress: LoadProgress) => void,
 * }} LoadOptions
 * @typedef {{
 *   context?: BaseAudioContext,
 *   destination?: AudioNode | null,
 * }} EngineOptions
 */

export class Engine {
  #requests = new Map();
  #nextId = 0;
  #loading;
  #loadDone = Promise.resolve();
  #closed = false;

  /**
   * Create an engine on a shared AudioContext, or on a caller-provided context/destination.
   * Pass `destination: null` to route `engine.volume` or `engine.node` manually.
   *
   * @param {EngineOptions} [options]
   * @returns {Promise<Engine>}
   */
  static async create({ context, destination } = {}) {
    const createdContext = !context && !sharedContext;
    const audioContext = context ?? (sharedContext ??= new AudioContext({ latencyHint: 'interactive' }));
    try {
      const [wasm] = await Promise.all([getWasm(), registerWorklet(audioContext)]);
      return new Engine(audioContext, wasm, { destination });
    } catch (error) {
      if (createdContext && sharedContext === audioContext) {
        sharedContext = undefined;
        audioContext.close().catch(() => {});
      }
      throw error;
    }
  }

  /**
   * @param {BaseAudioContext} context
   * @param {ArrayBuffer} wasm
   * @param {{ destination?: AudioNode | null }} [options]
   */
  constructor(context, wasm, { destination = context.destination } = {}) {
    this.context = context;
    /** @type {((voices: number) => void) | null} */
    this.onvoices = null;
    /** @type {((key: number) => void) | null} */
    this.onkeyswitch = null;
    /** @type {((event: TriggerEvent) => void) | null} */
    this.ontrigger = null;
    /** @type {((error: Error) => void) | null} */
    this.onfail = null;
    this.node = new AudioWorkletNode(context, 'sfizz', {
      numberOfInputs: 0,
      outputChannelCount: [2],
      processorOptions: { wasm },
    });
    this.volume = new GainNode(context);
    this.node.connect(this.volume);
    if (destination)
      this.volume.connect(destination);

    this.node.port.onmessage = ({ data }) => this.#receive(data);
    this.node.onprocessorerror = () => this.#fail(new Error('sfizz stopped working'));
  }

  #receive({ id, result, error, voices, keyswitch, triggers }) {
    if (voices !== undefined) {
      this.onvoices?.(voices);
      return;
    }
    if (keyswitch !== undefined) {
      this.onkeyswitch?.(keyswitch);
      return;
    }
    if (triggers !== undefined) {
      for (const event of triggers)
        this.ontrigger?.(event);
      return;
    }

    const request = this.#requests.get(id);
    this.#requests.delete(id);
    if (error)
      request ? request.reject(new Error(error)) : console.error(error);
    else
      request?.resolve(result);
  }

  #rejectPending(error) {
    for (const { reject } of this.#requests.values())
      reject(error);

    this.#requests.clear();
  }

  #fail(error) {
    this.#rejectPending(error);
    this.onfail?.(error);
  }

  #send(method, ...args) {
    this.node.port.postMessage({ method, args });
  }

  #request(method, args, transfer = []) {
    return new Promise((resolve, reject) => {
      const id = this.#nextId++;
      this.#requests.set(id, { resolve, reject });
      this.node.port.postMessage({ id, method, args }, transfer);
    });
  }

  /**
   * Trigger a note.
   *
   * @param {number} note MIDI note number (0–127)
   * @param {number} [velocity=0.8] normalized velocity (0–1)
   */
  noteOn(note, velocity = 0.8) {
    this.#send('noteOn', note, velocity);
  }

  /**
   * Release a note.
   *
   * @param {number} note MIDI note number (0–127)
   * @param {number} [velocity=0] normalized release velocity (0–1)
   */
  noteOff(note, velocity = 0) {
    this.#send('noteOff', note, velocity);
  }

  /**
   * Set a MIDI continuous controller.
   *
   * @param {number} cc controller number (0–127)
   * @param {number} value normalized value (0–1)
   */
  cc(cc, value) {
    this.#send('cc', cc, value);
  }

  /**
   * Set the pitch wheel.
   *
   * @param {number} value normalized bend (-1 to 1, 0 is center)
   */
  pitchWheel(value) {
    this.#send('pitchWheel', value);
  }

  /**
   * Set channel aftertouch (pressure).
   *
   * @param {number} value normalized pressure (0–1)
   */
  aftertouch(value) {
    this.#send('aftertouch', value);
  }

  /**
   * Set polyphonic key aftertouch (pressure).
   *
   * @param {number} note MIDI note number (0–127)
   * @param {number} value normalized pressure (0–1)
   */
  polyAftertouch(note, value) {
    this.#send('polyAftertouch', note, value);
  }

  /**
   * Enable or disable live voice trigger notifications (`ontrigger`).
   *
   * @param {boolean} enabled
   */
  setTrace(enabled) {
    this.#send('setTrace', Boolean(enabled));
  }

  /**
   * Load an instrument, and return its description.
   *
   * @param {string | URL} address SFZ file URL, or base folder URL when `text` is given
   * @param {LoadOptions} [options]
   * @returns {Promise<InstrumentDescription>}
   */
  async load(address, { text, keepFiles = false, onprogress } = {}) {
    // Only the last load matters; wait for any superseded load to clean up first
    const previous = this.#loadDone;
    this.#loading?.abort();
    const controller = new AbortController();
    this.#loading = controller;
    const { signal } = controller;

    let finish;
    this.#loadDone = new Promise((resolve) => { finish = resolve; });

    const added = [];
    try {
      await previous;
      signal.throwIfAborted();

      let url = downloadUrl(address);
      if (text !== undefined && url.pathname.endsWith('/'))
        url = new URL('inline.sfz', url);

      const main = pathOfUrl(url);
      const tried = new Set();
      let missing;
      const progress = { files: 0, total: 0, bytes: 0 };

      const data = text === undefined
        ? await this.#download(url, signal)
        : new TextEncoder().encode(text).buffer;
      signal.throwIfAborted();
      await this.#request('add', [main, data], [data]);
      added.push(main);

      // An included file can need others, so load again after each round
      for (;;) {
        signal.throwIfAborted();
        missing = await this.#request('load', [main]);
        signal.throwIfAborted();
        const queue = [...new Set(missing)].filter((path) => !tried.has(path));
        if (queue.length === 0)
          break;

        progress.total += queue.length;
        const worker = async () => {
          while (queue.length) {
            const path = queue.pop();
            tried.add(path);
            try {
              const target = urlOfPath(path, url);
              if (!target)
                throw new Error(`Refused to download ${path} outside ${url.origin}`);

              const file = await this.#download(target, signal);
              signal.throwIfAborted();
              progress.bytes += file.byteLength;
              await this.#request('add', [path, file], [file]);
              added.push(path);
            } catch (error) {
              signal.throwIfAborted();
              console.warn(error.message);
            }
            signal.throwIfAborted();
            progress.files++;
            onprogress?.(progress);
          }
        };
        await Promise.all(Array.from({ length: Math.min(PARALLEL_DOWNLOADS, queue.length) }, worker));
      }

      const description = await this.#request('describe', []);
      signal.throwIfAborted();
      const folder = main.slice(0, main.lastIndexOf('/') + 1);
      return {
        ...description,
        missing: missing.map((path) => path.startsWith(folder) ? path.slice(folder.length) : path),
      };
    } finally {
      if (!keepFiles && !this.#closed && added.length)
        this.#send('remove', added);

      finish();
    }
  }

  async #download(url, signal) {
    let response;
    try {
      response = await fetch(url, { signal, credentials: 'omit' });
    } catch {
      signal.throwIfAborted();
      throw new Error(`Could not download ${url}. Its site may not let other pages read it.`);
    }
    if (!response.ok)
      throw new Error(`Could not download ${url} (${response.status})`);

    return response.arrayBuffer();
  }

  close() {
    if (this.#closed)
      return;

    this.#closed = true;
    this.#loading?.abort();
    this.#rejectPending(new DOMException('Engine closed', 'AbortError'));
    this.#send('close');
    this.node.disconnect();
    this.volume.disconnect();
  }
}

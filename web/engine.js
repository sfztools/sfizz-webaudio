// SPDX-License-Identifier: MIT

// Plays SFZ instruments in the page, and downloads the files that they need.

const PARALLEL_DOWNLOADS = 8;

let shared; // The audio context is the same for all the players of the page

function getContext() {
  shared ??= (async () => {
    const context = new AudioContext({ latencyHint: 'interactive' });
    const [response] = await Promise.all([
      fetch(new URL('sfizz.wasm', import.meta.url)),
      context.audioWorklet.addModule(new URL('processor.js', import.meta.url)),
    ]);
    if (!response.ok)
      throw new Error(`Could not download sfizz (${response.status})`);

    return { context, wasm: await response.arrayBuffer() };
  })();
  // Let the next player try again
  shared.catch(() => { shared = undefined; });
  return shared;
}

/**
 * The address to download, for the address of a file or a folder that is shown on GitHub.
 */
export function downloadUrl(address) {
  const url = new URL(address, document.baseURI);
  const match = url.hostname === 'github.com'
    && url.pathname.match(/^\/([^/]+\/[^/]+)\/(?:blob|raw|tree)\/(.+)$/);
  return match ? new URL(`https://raw.githubusercontent.com/${match[1]}/${match[2]}`) : url;
}

/**
 * The same for a folder, with the "/" that the addresses inside of it need.
 */
export function folderUrl(address) {
  const url = downloadUrl(address);
  if (!url.pathname.endsWith('/'))
    url.pathname += '/';

  return url;
}

// The files of sfizz are at /host/folder/file, so that "../" works in the SFZ files

function pathOfUrl(url) {
  return `/${url.host}${decodeURIComponent(url.pathname)}`;
}

function urlOfPath(path, protocol) {
  const [host, ...parts] = path.slice(1).split('/');
  return `${protocol}//${host}/${parts.map(encodeURIComponent).join('/')}`;
}

export class Engine {
  static async create() {
    const { context, wasm } = await getContext();
    return new Engine(context, wasm);
  }

  constructor(context, wasm) {
    this.context = context;
    this.requests = new Map();
    this.nextId = 0;
    this.onvoices = null; // Called with the number of voices, when it changes
    this.onkeyswitch = null; // Called with the key of the current keyswitch, when it changes
    this.onfail = null; // Called with the error, when sfizz cannot play anymore
    this.node = new AudioWorkletNode(context, 'sfizz', {
      numberOfInputs: 0,
      outputChannelCount: [2],
      processorOptions: { wasm },
    });
    this.volume = new GainNode(context);
    this.node.connect(this.volume).connect(context.destination);
    this.node.port.onmessage = ({ data }) => this.receive(data);
    this.node.onprocessorerror = () => this.fail(new Error('sfizz stopped working'));
  }

  receive({ id, result, error, voices, keyswitch }) {
    if (voices !== undefined) {
      this.onvoices?.(voices);
      return;
    }
    if (keyswitch !== undefined) {
      this.onkeyswitch?.(keyswitch);
      return;
    }

    const request = this.requests.get(id);
    this.requests.delete(id);
    if (error)
      request ? request.reject(new Error(error)) : console.error(error);
    else
      request?.resolve(result);
  }

  fail(error) {
    for (const { reject } of this.requests.values())
      reject(error);

    this.requests.clear();
    this.onfail?.(error);
  }

  send(method, ...args) {
    this.node.port.postMessage({ method, args });
  }

  request(method, args, transfer = []) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.requests.set(id, { resolve, reject });
      this.node.port.postMessage({ id, method, args }, transfer);
    });
  }

  /**
   * Load an instrument, and return its description.
   *
   * @param {URL} url the address of the SFZ file, from which the others are found
   * @param {object} options
   * @param {string} options.text the content of the SFZ file, downloaded if missing
   * @param {boolean} options.keepFiles whether to keep the samples for the next loads
   * @param {(progress: { files, total, bytes }) => void} options.onprogress
   */
  async load(url, { text, keepFiles = false, onprogress } = {}) {
    // Only the last load matters
    this.loading?.abort();
    this.loading = new AbortController();
    const { signal } = this.loading;

    const main = pathOfUrl(url);
    const tried = new Set();
    let missing;
    const downloaded = [];
    const progress = { files: 0, total: 0, bytes: 0 };

    const data = text === undefined
      ? await this.download(url, signal)
      : new TextEncoder().encode(text).buffer;
    signal.throwIfAborted();
    await this.request('write', [main, data], [data]);

    // An included file can need others, so load again after each round
    for (;;) {
      missing = await this.request('load', [main]);
      const queue = missing.filter((path) => !tried.has(path));
      signal.throwIfAborted();
      if (queue.length === 0)
        break;

      progress.total += queue.length;
      const worker = async () => {
        for (let path = queue.pop(); path; path = queue.pop()) {
          tried.add(path);
          try {
            const file = await this.download(urlOfPath(path, url.protocol), signal);
            progress.bytes += file.byteLength;
            await this.request('write', [path, file], [file]);
            downloaded.push(path);
          } catch (error) {
            signal.throwIfAborted();
            console.warn(error.message);
          }
          progress.files++;
          onprogress?.(progress);
        }
      };
      await Promise.all(Array.from({ length: PARALLEL_DOWNLOADS }, worker));
    }

    const description = await this.request('describe', []);
    // sfizz has decoded all the samples by now
    if (!keepFiles)
      this.send('remove', downloaded);

    signal.throwIfAborted();
    const folder = main.slice(0, main.lastIndexOf('/') + 1);
    return {
      ...description,
      missing: missing.map((path) => path.startsWith(folder) ? path.slice(folder.length) : path),
    };
  }

  async download(url, signal) {
    let response;
    try {
      response = await fetch(url, { signal, credentials: 'omit' });
    } catch (error) {
      signal.throwIfAborted();
      throw new Error(`Could not download ${url}. Its site may not let other pages read it.`);
    }
    if (!response.ok)
      throw new Error(`Could not download ${url} (${response.status})`);

    return response.arrayBuffer();
  }

  close() {
    this.loading?.abort();
    this.send('close');
    this.node.disconnect();
    this.volume.disconnect();
  }
}

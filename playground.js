// SPDX-License-Identifier: MIT

// Plays and shares inline SFZ text from query or hash parameters.

export const MAX_SFZ_BYTES = 2 * 1024 * 1024;

export const PRESETS = [
  {
    id: 'organ',
    name: 'Drawbar organ',
    sfz: `<control>
label_cc12=Bass 16'
set_cc12=112
label_cc13=Main 8'
set_cc13=127
label_cc14=Octave 4'
set_cc14=88
label_cc15=Bright 2'
set_cc15=40
label_cc16=Percussion
set_cc16=60
label_cc17=Key click
set_cc17=22
label_cc18=Rotary
set_cc18=74
label_cc19=Depth
set_cc19=52
label_cc74=Tone
set_cc74=64
label_cc72=Release
set_cc72=30

<global>
lokey=36 hikey=96 ampeg_attack=0.005 ampeg_release=0.08 ampeg_release_oncc72=1 volume=-20
fil_type=lpf_2p cutoff=1500 cutoff_oncc74=4800
sw_lokey=24 sw_hikey=26 sw_default=24

<master> sw_last=24 sw_label=Slow rotary
lfo01_freq=0.8 lfo01_volume_oncc18=2 lfo01_pitch_oncc19=8
<region> sample=*sine transpose=19 amplitude_oncc16=70 ampeg_decay=0.25 ampeg_sustain=0
<region> sample=*noise amplitude_oncc17=20 ampeg_decay=0.01 ampeg_sustain=0
<region> sample=*sine transpose=-12 amplitude_oncc12=60
<region> sample=*sine transpose=0 amplitude_oncc13=60
<region> sample=*sine transpose=12 amplitude_oncc14=60
<region> sample=*sine transpose=24 amplitude_oncc15=60

<master> sw_last=25 sw_label=Fast rotary
lfo01_freq=6.5 lfo01_volume_oncc18=2 lfo01_pitch_oncc19=8
<region> sample=*sine transpose=19 amplitude_oncc16=70 ampeg_decay=0.25 ampeg_sustain=0
<region> sample=*noise amplitude_oncc17=20 ampeg_decay=0.01 ampeg_sustain=0
<region> sample=*sine transpose=-12 amplitude_oncc12=60
<region> sample=*sine transpose=0 amplitude_oncc13=60
<region> sample=*sine transpose=12 amplitude_oncc14=60
<region> sample=*sine transpose=24 amplitude_oncc15=60

<master> sw_last=26 sw_label=Rotary off
<region> sample=*sine transpose=19 amplitude_oncc16=70 ampeg_decay=0.25 ampeg_sustain=0
<region> sample=*noise amplitude_oncc17=20 ampeg_decay=0.01 ampeg_sustain=0
<region> sample=*sine transpose=-12 amplitude_oncc12=60
<region> sample=*sine transpose=0 amplitude_oncc13=60
<region> sample=*sine transpose=12 amplitude_oncc14=60
<region> sample=*sine transpose=24 amplitude_oncc15=60`,
  },
  {
    id: 'saw',
    name: 'Filtered sawtooth',
    sfz: `<control>
set_hdcc1=0.6 label_cc1=Cutoff
set_hdcc20=0.3 label_cc20=Resonance

<global>
cutoff=200 cutoff_cc1=7200
resonance_cc20=30
ampeg_release=0.3

<region> sample=*saw`,
  },
  {
    id: 'snare',
    name: 'Snare velocity layers',
    base: 'https://github.com/studiorack/avl-drumkits/blob/b06cb2c27359cbc68a830a82bddced05bd73d1a0/',
    keys: '36-60',
    credits: 'AVL Drumkits by Glen MacArthur, CC BY-SA 3.0.',
    sfz: `<control> default_path=Samples/

// The same snare, tuned by the key
<group> lokey=36 hikey=60 pitch_keycenter=48 loop_mode=one_shot
<region> hivel=26            sample=38-PearlSnare-1.flac
<region> lovel=27 hivel=52   sample=38-PearlSnare-2.flac
<region> lovel=53 hivel=77   sample=38-PearlSnare-3.flac
<region> lovel=78 hivel=102  sample=38-PearlSnare-4.flac
<region> lovel=103           sample=38-PearlSnare-5.flac`,
  },
  {
    id: 'minimal',
    name: 'Minimal',
    sfz: '<region> sample=*sine',
  },
];

const SYNC_DELAY = 400; // After the last change, in milliseconds
const FEEDBACK_DELAY = 2500;
const B64_CHUNK_SIZE = 0x8000;
const FALSE_VALUES = new Set(['false', '0', 'off', 'no']);
const READ_ERROR = 'Could not read the SFZ from this link. It may be incomplete or corrupted.';
const TOO_LONG_ERROR = 'The SFZ text is too long';

export function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += B64_CHUNK_SIZE)
    binary += String.fromCharCode(...bytes.subarray(i, i + B64_CHUNK_SIZE));

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(encoded) {
  const binary = atob(encoded.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

// Stops at a size, because a short link can expand to a very long text
async function transform(bytes, stream, maxBytes = Infinity) {
  let total = 0;
  const limit = new TransformStream({
    transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > maxBytes)
        throw new Error(TOO_LONG_ERROR);

      controller.enqueue(chunk);
    },
  });
  const output = new Blob([bytes]).stream().pipeThrough(stream).pipeThrough(limit);
  return new Uint8Array(await new Response(output).arrayBuffer());
}

export async function compressSfz(text) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength > MAX_SFZ_BYTES)
    throw new Error(TOO_LONG_ERROR);

  return bytesToBase64Url(await transform(bytes, new CompressionStream('deflate-raw')));
}

export async function decompressSfz(encoded) {
  const bytes = await transform(base64UrlToBytes(encoded), new DecompressionStream('deflate-raw'), MAX_SFZ_BYTES);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

/** The state in a link. "sfz" is undefined if the link has no SFZ text. */
export async function readPlaygroundUrl(address) {
  const { hash, searchParams } = new URL(address);
  const sources = [new URLSearchParams(hash.slice(1)), searchParams]; // The fragment goes first
  const get = (key) => sources.find((params) => params.has(key))?.get(key);
  const source = sources.find((params) => params.has('z') || params.has('sfz'));

  let sfz = source?.get('sfz') ?? undefined;
  if (source?.has('z')) {
    try {
      sfz = await decompressSfz(source.get('z'));
    } catch (error) {
      if (error.message === TOO_LONG_ERROR)
        throw error;

      throw new Error(READ_ERROR);
    }
  }

  const readonly = get('readonly');
  return {
    sfz,
    base: get('base') || undefined,
    keys: get('keys') || undefined,
    labels: get('labels') || undefined,
    log: get('log'),
    readonly: readonly !== undefined && !FALSE_VALUES.has(readonly.trim().toLowerCase()),
  };
}

export async function buildShareUrl(address, { sfz, base, keys, labels, log, readonly }) {
  const plain = new URLSearchParams({ sfz });
  const compressed = new URLSearchParams({ z: await compressSfz(sfz) });
  const params = compressed.toString().length < plain.toString().length ? compressed : plain;
  for (const [key, value] of Object.entries({ base, keys, labels, log, readonly: readonly ? '1' : undefined })) {
    if (value !== undefined)
      params.set(key, value);
  }

  const url = new URL(address);
  url.search = '';
  url.hash = params;
  return url.href;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const helper = document.createElement('textarea');
    helper.value = text;
    helper.readOnly = true;
    helper.style.cssText = 'position: fixed; top: -9999px';
    document.body.append(helper);
    helper.select();
    const copied = document.execCommand('copy');
    helper.remove();
    return copied;
  }
}

function setupPage() {
  const find = (selector) => document.querySelector(selector);
  const presetSelect = find('#preset');
  const shareButton = find('#share');
  const inputs = { base: find('#base'), keys: find('#keys') };

  let player;
  let current; // The options of the link which have no input in the page
  let loadToken = 0;
  let syncToken = 0;
  let syncTimer;
  let feedbackTimer;

  presetSelect.append(new Option('Presets…', ''), ...PRESETS.map(({ id, name }) => new Option(name, id)));
  shareButton.hidden = !navigator.share;

  function showFeedback(message) {
    clearTimeout(feedbackTimer);
    find('#feedback').textContent = message;
    feedbackTimer = setTimeout(() => { find('#feedback').textContent = ''; }, FEEDBACK_DELAY);
  }

  function showError(message) {
    find('#error').textContent = message;
    find('#error').hidden = !message;
  }

  const getState = () => ({
    ...current,
    sfz: player.text,
    base: inputs.base.value.trim() || undefined,
    keys: inputs.keys.value.trim() || undefined,
  });

  function showPreset() {
    const { sfz, base } = getState();
    const preset = PRESETS.find((candidate) => candidate.sfz === sfz && candidate.base === base);
    presetSelect.value = preset?.id ?? '';
    find('#credits').textContent = preset?.credits ?? '';
  }

  function cancelSync() {
    clearTimeout(syncTimer);
    syncTimer = undefined;
    syncToken++;
  }

  async function syncUrl() {
    cancelSync();
    const token = syncToken;
    try {
      const url = await buildShareUrl(location.href, getState());
      if (token === syncToken)
        history.replaceState(null, '', url);

      return url;
    } catch (error) {
      if (token === syncToken)
        showError(error.message);

      return undefined;
    }
  }

  function syncUrlSoon() {
    cancelSync();
    syncTimer = setTimeout(syncUrl, SYNC_DELAY);
  }

  function setOption(name, value) {
    if (value === undefined)
      player.removeAttribute(name);
    else
      player.setAttribute(name, value);
  }

  function show({ sfz = '', base, keys, labels, log, readonly }) {
    current = { labels, log, readonly };
    inputs.base.value = base ?? '';
    inputs.keys.value = keys ?? '';
    find('#options').open = Boolean(base || keys);

    player = document.createElement('sfizz-player');
    for (const [name, value] of Object.entries({ base, keys, labels, log }))
      setOption(name, value);

    player.toggleAttribute('readonly', Boolean(readonly));
    player.text = sfz;
    player.addEventListener('input', (event) => {
      // The sliders of the player have "input" events too
      if (!event.composedPath()[0].matches('textarea'))
        return;

      showError('');
      showPreset();
      syncUrlSoon();
    });
    find('#instrument').replaceChildren(player);
    showPreset();
  }

  async function loadFromUrl() {
    const token = ++loadToken;
    cancelSync();
    let state = {};
    let problem = '';
    try {
      state = await readPlaygroundUrl(location.href);
      if (state.sfz === undefined) {
        const { sfz, base, keys } = PRESETS[0];
        state = { ...state, sfz, base: state.base ?? base, keys: state.keys ?? keys };
      }
    } catch (error) {
      problem = error.message;
    }
    if (token !== loadToken)
      return;

    showError(problem);
    show(state);
  }

  presetSelect.addEventListener('change', async () => {
    const preset = PRESETS.find(({ id }) => id === presetSelect.value);
    if (!preset)
      return;

    const token = ++loadToken;
    if (syncTimer)
      await syncUrl();
    else
      cancelSync();

    if (token !== loadToken)
      return;

    showError('');
    show({ ...current, ...preset, readonly: false });
    const url = await buildShareUrl(location.href, getState());
    if (token === loadToken)
      history.pushState(null, '', url);
  });

  for (const [name, event] of [['base', 'change'], ['keys', 'input']]) {
    inputs[name].addEventListener(event, () => {
      setOption(name, getState()[name]);
      showPreset();
      syncUrlSoon();
    });
  }

  async function copy(text, message) {
    showFeedback(await copyText(text) ? message : 'Could not copy');
  }

  find('#copy-link').addEventListener('click', async () => {
    const url = await syncUrl();
    if (url)
      copy(url, 'Link copied');
  });
  find('#copy-sfz').addEventListener('click', () => copy(player.text, 'SFZ copied'));
  shareButton.addEventListener('click', async () => {
    const url = await syncUrl();
    if (!url)
      return;

    try {
      await navigator.share({ title: 'SFZ playground', url });
    } catch (error) {
      if (error.name !== 'AbortError')
        copy(url, 'Link copied');
    }
  });

  window.addEventListener('popstate', loadFromUrl);
  loadFromUrl();
}

// The tests import this file without a page
if (globalThis.document)
  setupPage();

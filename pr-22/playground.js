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

const SHARE_SYNC_DELAY = 400;
const FEEDBACK_DELAY = 2500;
const B64_CHUNK_SIZE = 0x8000;
const FALSE_VALUES = new Set(['false', '0', 'off', 'no']);
const READ_ERROR = 'Could not read the SFZ from this link. It may be incomplete or corrupted.';

export function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += B64_CHUNK_SIZE) {
    const chunk = bytes.subarray(i, i + B64_CHUNK_SIZE);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(encoded) {
  const normalized = String(encoded).replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (normalized.length % 4 === 1 || /[^A-Za-z0-9+/=]/.test(normalized))
    throw new Error('Invalid base64url data');

  const padLength = (4 - (normalized.length % 4)) % 4;
  const padded = normalized.endsWith('=') ? normalized : normalized + '='.repeat(padLength);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++)
    bytes[i] = binary.charCodeAt(i);

  return bytes;
}

function concatBytes(chunks, totalLength) {
  const output = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function pipeStream(input, stream, maxOutputBytes = Infinity) {
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  const writePromise = (async () => {
    try {
      if (input.byteLength > 0)
        await writer.write(input);

      await writer.close();
    } catch (error) {
      await writer.abort(error).catch(() => {});
      throw error;
    }
  })();

  const readPromise = (async () => {
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done)
          break;

        total += value.byteLength;
        if (total > maxOutputBytes) {
          const error = new Error('SFZ payload exceeds maximum allowed size');
          await reader.cancel(error).catch(() => {});
          await writer.abort(error).catch(() => {});
          throw error;
        }
        chunks.push(value);
      }
      return concatBytes(chunks, total);
    } catch (error) {
      await reader.cancel(error).catch(() => {});
      throw error;
    }
  })();

  const [, output] = await Promise.all([writePromise, readPromise]);
  return output;
}

export async function compressSfz(text) {
  const input = new TextEncoder().encode(String(text));
  const compressed = await pipeStream(input, new CompressionStream('deflate-raw'));
  return bytesToBase64Url(compressed);
}

export async function decompressSfz(encoded) {
  const input = base64UrlToBytes(encoded);
  const output = await pipeStream(input, new DecompressionStream('deflate-raw'), MAX_SFZ_BYTES);
  return new TextDecoder('utf-8', { fatal: true }).decode(output);
}

function getParam(hashParams, searchParams, key) {
  if (hashParams.has(key))
    return hashParams.get(key);

  if (searchParams.has(key))
    return searchParams.get(key);

  return undefined;
}

export async function readPlaygroundUrl(urlLike) {
  const url = new URL(urlLike);
  const searchParams = new URLSearchParams(url.search);
  const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));

  let fromUrl = false;
  let sfz;
  try {
    if (hashParams.has('z')) {
      fromUrl = true;
      sfz = await decompressSfz(hashParams.get('z'));
    } else if (hashParams.has('sfz')) {
      fromUrl = true;
      sfz = hashParams.get('sfz');
    } else if (searchParams.has('z')) {
      fromUrl = true;
      sfz = await decompressSfz(searchParams.get('z'));
    } else if (searchParams.has('sfz')) {
      fromUrl = true;
      sfz = searchParams.get('sfz');
    }
  } catch {
    throw new Error(READ_ERROR);
  }

  const base = getParam(hashParams, searchParams, 'base') || undefined;
  const keys = getParam(hashParams, searchParams, 'keys') || undefined;
  const labels = getParam(hashParams, searchParams, 'labels') || undefined;
  const log = getParam(hashParams, searchParams, 'log');
  const readonlyRaw = getParam(hashParams, searchParams, 'readonly');
  const readonly = readonlyRaw !== undefined && !FALSE_VALUES.has(readonlyRaw.trim().toLowerCase());

  return {
    fromUrl,
    sfz,
    base,
    keys,
    labels,
    log,
    readonly,
  };
}

export async function buildShareUrl(baseHref, state = {}) {
  const url = new URL(baseHref);
  url.search = '';
  url.hash = '';

  const sfz = state.sfz ?? '';
  const plainPair = ['sfz', sfz];
  const plainEncoded = new URLSearchParams([plainPair]).toString();

  let primaryPair = plainPair;
  if (typeof CompressionStream === 'function') {
    const compressed = await compressSfz(sfz);
    const compressedPair = ['z', compressed];
    const compressedEncoded = new URLSearchParams([compressedPair]).toString();
    if (compressedEncoded.length < plainEncoded.length)
      primaryPair = compressedPair;
  }

  const params = new URLSearchParams([primaryPair]);
  const base = state.base?.trim();
  const keys = state.keys?.trim();
  const labels = state.labels?.trim();
  const log = state.log;

  if (base)
    params.set('base', base);
  if (keys)
    params.set('keys', keys);
  if (labels)
    params.set('labels', labels);
  if (log !== undefined)
    params.set('log', log);
  if (state.readonly)
    params.set('readonly', '1');

  url.hash = params.toString();
  return url.href;
}

function findMatchingPreset(sfz, base) {
  const normalizedBase = base?.trim() || undefined;
  return PRESETS.find((preset) => preset.sfz === sfz && (preset.base || undefined) === normalizedBase);
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  const helper = document.createElement('textarea');
  helper.value = text;
  helper.setAttribute('readonly', '');
  helper.style.position = 'fixed';
  helper.style.top = '-9999px';
  helper.style.left = '-9999px';
  document.body.append(helper);
  helper.select();
  try {
    document.execCommand('copy');
  } finally {
    helper.remove();
  }
}

if (typeof document !== 'undefined' && document.querySelector('#instrument')) {
  const presetSelect = document.querySelector('#preset');
  const copyLinkButton = document.querySelector('#copy-link');
  const copySfzButton = document.querySelector('#copy-sfz');
  const shareButton = document.querySelector('#share');
  const feedbackEl = document.querySelector('#feedback');
  const optionsDetails = document.querySelector('#options');
  const baseInput = document.querySelector('#base');
  const keysInput = document.querySelector('#keys');
  const errorEl = document.querySelector('#error');
  const container = document.querySelector('#instrument');

  presetSelect.append(
    new Option('Presets…', ''),
    ...PRESETS.map(({ id, name }) => new Option(name, id)),
  );

  if (typeof navigator.share === 'function')
    shareButton.hidden = false;

  let player;
  let current = {
    base: undefined,
    keys: undefined,
    labels: undefined,
    log: undefined,
    readonly: false,
  };
  let loadToken = 0;
  let syncToken = 0;
  let syncTimer;
  let feedbackTimer;

  function showFeedback(message) {
    clearTimeout(feedbackTimer);
    feedbackEl.textContent = message;
    feedbackTimer = setTimeout(() => { feedbackEl.textContent = ''; }, FEEDBACK_DELAY);
  }

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = !message;
  }

  function getState() {
    return {
      sfz: player?.text ?? '',
      base: baseInput.value.trim() || undefined,
      keys: keysInput.value.trim() || undefined,
      labels: current.labels,
      log: current.log,
      readonly: current.readonly,
    };
  }

  function syncPresetSelection() {
    const match = findMatchingPreset(player?.text ?? '', baseInput.value);
    presetSelect.value = match ? match.id : '';
  }

  function cancelSync() {
    clearTimeout(syncTimer);
    syncToken++;
  }

  async function syncUrlNow() {
    cancelSync();
    const token = syncToken;
    const url = await buildShareUrl(location.href, getState());
    if (token !== syncToken)
      return url;

    history.replaceState(null, '', url);
    return url;
  }

  function scheduleSyncUrl() {
    clearTimeout(syncTimer);
    const token = ++syncToken;
    syncTimer = setTimeout(async () => {
      const url = await buildShareUrl(location.href, getState());
      if (token === syncToken)
        history.replaceState(null, '', url);
    }, SHARE_SYNC_DELAY);
  }

  function applyOptionalAttr(element, name, value) {
    if (value !== undefined && value !== '')
      element.setAttribute(name, value);
    else if (value === '')
      element.setAttribute(name, '');
    else
      element.removeAttribute(name);
  }

  function mountPlayer(state) {
    current = {
      base: state.base,
      keys: state.keys,
      labels: state.labels,
      log: state.log,
      readonly: Boolean(state.readonly),
    };
    const next = document.createElement('sfizz-player');
    applyOptionalAttr(next, 'base', current.base);
    applyOptionalAttr(next, 'keys', current.keys);
    applyOptionalAttr(next, 'labels', current.labels);
    applyOptionalAttr(next, 'log', current.log);
    if (current.readonly)
      next.setAttribute('readonly', '');

    next.text = state.sfz ?? '';
    next.addEventListener('input', (event) => {
      // Ignore volume/velocity/CC range sliders inside <sfizz-player>'s shadow DOM
      const target = event.composedPath()[0];
      if (!target?.matches?.('textarea'))
        return;

      showError('');
      syncPresetSelection();
      scheduleSyncUrl();
    });
    player = next;
    container.replaceChildren(next);
  }

  function applyInputs(state) {
    baseInput.value = state.base ?? '';
    keysInput.value = state.keys ?? '';
    optionsDetails.open = Boolean(baseInput.value || keysInput.value);
  }

  async function loadFromUrl() {
    const token = ++loadToken;
    cancelSync();
    let parsed;
    try {
      parsed = await readPlaygroundUrl(location.href);
    } catch (error) {
      if (token !== loadToken)
        return;

      showError(error.message);
      presetSelect.value = '';
      applyInputs({ base: '', keys: '' });
      mountPlayer({ sfz: '' });
      return;
    }

    if (token !== loadToken)
      return;

    showError('');
    if (parsed.fromUrl) {
      applyInputs(parsed);
      mountPlayer(parsed);
      syncPresetSelection();
    } else {
      const preset = PRESETS[0];
      const state = {
        sfz: preset.sfz,
        base: preset.base,
        keys: preset.keys,
        labels: parsed.labels,
        log: parsed.log,
        readonly: parsed.readonly,
      };
      applyInputs(state);
      mountPlayer(state);
      presetSelect.value = preset.id;
    }
  }

  presetSelect.addEventListener('change', async () => {
    const preset = PRESETS.find((candidate) => candidate.id === presetSelect.value);
    if (!preset)
      return;

    const token = ++loadToken;
    cancelSync();
    showError('');
    const state = {
      sfz: preset.sfz,
      base: preset.base,
      keys: preset.keys,
      labels: current.labels,
      log: current.log,
      readonly: false,
    };
    applyInputs(state);
    mountPlayer(state);
    const url = await buildShareUrl(location.href, getState());
    if (token === loadToken)
      history.pushState(null, '', url);
  });

  baseInput.addEventListener('input', () => {
    const value = baseInput.value.trim();
    current.base = value || undefined;
    if (player) {
      if (value)
        player.setAttribute('base', value);
      else
        player.removeAttribute('base');
    }
    syncPresetSelection();
    scheduleSyncUrl();
  });

  keysInput.addEventListener('input', () => {
    const value = keysInput.value.trim();
    current.keys = value || undefined;
    if (player) {
      if (value)
        player.setAttribute('keys', value);
      else
        player.removeAttribute('keys');
    }
    scheduleSyncUrl();
  });

  copyLinkButton.addEventListener('click', async () => {
    const url = await syncUrlNow();
    await copyText(url);
    showFeedback('Link copied');
  });

  copySfzButton.addEventListener('click', async () => {
    await copyText(player?.text ?? '');
    showFeedback('SFZ copied');
  });

  shareButton.addEventListener('click', async () => {
    const url = await syncUrlNow();
    try {
      await navigator.share({ title: 'SFZ playground', url });
    } catch (error) {
      if (error?.name === 'AbortError')
        return;

      await copyText(url);
      showFeedback('Link copied');
    }
  });

  window.addEventListener('popstate', loadFromUrl);
  window.addEventListener('hashchange', loadFromUrl);
  loadFromUrl();
}

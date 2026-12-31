# sfizz on the web

Plays [SFZ](https://sfzformat.com) instruments in web pages with [sfizz](https://github.com/sfztools/sfizz), compiled to WebAssembly.

- **Examples in a page**: <https://sfztools.github.io/sfizz-webaudio/> shows SFZ text that can be changed and played, with a keyboard and the controls of the example.
- **Playground**: <https://sfztools.github.io/sfizz-webaudio/playground.html> edits and shares inline SFZ snippets as a link, with optional compression.
- **Whole instruments**: <https://sfztools.github.io/sfizz-webaudio/player.html> loads an SFZ file and its samples from the web, and plays it with a MIDI keyboard.

It is a set of static files, so any host works, GitHub Pages included. No special HTTP header is needed.

## Add a player to a page

Add the script once, and a `<sfizz-player>` for each example:

```html
<script type="module" src="https://sfztools.github.io/sfizz-webaudio/sfizz-player.js"></script>

<sfizz-player><textarea>
<region> sample=*saw cutoff=500 cutoff_cc1=6000
</textarea></sfizz-player>
```

The `<textarea>` lets you paste SFZ text as it is. Elsewhere, HTML takes `<region>` for a tag, so `<` has to be written `&lt;`.

The visitor presses Start or a key of the keyboard to hear it. Only the scripts are downloaded before that.

| Attribute | Description |
| :--- | :--- |
| `base` | The folder of the samples and the included files. It is the folder of the page by default. |
| `src` | The address of an SFZ file, to play it instead of a text. |
| `keys` | The lowest and the highest key to show, such as `36-60`. They are chosen from the instrument by default. |
| `labels` | Pitch labels on the keyboard: `names` (C-only names such as `C3`, `C4`, default) or `numbers` (MIDI note numbers on C, E, F, and B). Can also be changed from the `⚙` display menu. |
| `log` | Shows the triggered-region log strip below the keyboard (off by default; use `log="false"` to override `<meta name="sfizz-log">`). Can also be toggled from the `⚙` display menu. |
| `readonly` | Prevents the changes to the text. |

A site can also set site-wide defaults for every player on the page with meta tags. The corresponding attribute on each player takes precedence over them:

```html
<meta name="sfizz-base" content="/assets/samples/">
<meta name="sfizz-labels" content="numbers">
<meta name="sfizz-log" content="true">
```

`base` and `src` can be the addresses that GitHub shows in the browser. For example, this plays samples from a repository:

```html
<sfizz-player base="https://github.com/studiorack/avl-drumkits/tree/main/Samples"><textarea>
<region> sample=38-PearlSnare-5.flac
</textarea></sfizz-player>
```

These addresses cannot be in the SFZ text itself, where `//` starts a comment.

### In Markdown

With the script in the page, code blocks with the language `sfz-play` become players (including those wrapped by Jekyll/Rouge, Prism, or MkDocs Material):

````markdown
```sfz-play
<region> sample=*saw cutoff=500 cutoff_cc1=6000
```
````

On sites with client-side navigation (such as MkDocs Material instant loading, VitePress, or Astro), import and call `upgradeCodeBlocks(root)` after each page swap:

```js
import { upgradeCodeBlocks } from 'https://sfztools.github.io/sfizz-webaudio/sfizz-player.js';
upgradeCodeBlocks(document.querySelector('main'));
```

`upgradeCodeBlocks` also accepts an options object to set attributes on every player it creates. This is useful to set a shared sample folder without putting `default_path` in each SFZ text:

```js
upgradeCodeBlocks(document, { base: '/assets/samples/' });
```

| Option | Description |
| :--- | :--- |
| `base` | The folder of the samples, applied to every created player. |
| `keys` | The lowest and the highest key to show, such as `36-60`. |
| `labels` | Pitch labels on the keyboard (`names` or `numbers`). |
| `log` | Show (`true`) or hide (`false`) the triggered-region log strip. |
| `readonly` | Prevents changes to the SFZ text. |

An example that needs its own attributes has to be in HTML. In MkDocs, put it inside a `<div>`, which keeps Markdown away from the SFZ text:

```html
<div><sfizz-player base="https://github.com/studiorack/avl-drumkits/tree/main/Samples"><textarea>
<region> sample=38-PearlSnare-5.flac
</textarea></sfizz-player></div>
```

### Appearance

The player follows the light or dark [`color-scheme`](https://developer.mozilla.org/en-US/docs/Web/CSS/color-scheme) of the page. The CSS of the page can change its main color, with `sfizz-player { --accent: crimson; }`.

## Use from JavaScript

### Controlling `<sfizz-player>`

```js
const player = document.querySelector('sfizz-player');
player.addEventListener('load', ({ detail }) => console.log(detail.regions, detail.controls));
player.addEventListener('keyswitch', ({ detail }) => console.log(detail.key, detail.name));
player.addEventListener('trigger', ({ detail }) => console.log(detail.note, detail.regions));
player.addEventListener('error', ({ detail }) => console.error(detail));

player.text = '<region> sample=*saw cutoff=1200';
await player.start();
player.press(60, 0.8);   // note (0–127), velocity (0–1)
player.release(60);
player.stop();
```

| Member / Event | Description |
| :--- | :--- |
| `player.text` | Get or set the SFZ text in the editor (reloads automatically if running). |
| `player.ready` | `true` once the instrument has loaded. |
| `player.engine` | The running [`Engine`](#using-engine-without-the-ui) instance, or `undefined`. |
| `player.start()` | Starts the audio engine and loads the instrument; returns a `Promise`. |
| `player.stop()` | Stops the engine and releases its audio worklet and MIDI listeners. |
| `player.press(note, velocity?, source?)` | Triggers a note (`velocity` in `0–1`, default `0.8`). |
| `player.release(note, source?, velocity?)` | Releases a note pressed with the same `source`. |
| `player.receiveMidi(bytes)` | Handles a raw MIDI message such as `[0x90, 60, 100]`. |
| `load` / `keyswitch` / `trigger` / `error` | `CustomEvent`s fired with the instrument description, `{ key, name }`, `{ note, velocity, trigger, regions }` (when logging is enabled), or `Error` in `event.detail`. |

### Using `Engine` without the UI

Import `Engine` directly to embed sfizz in your own Web Audio graph:

```js
import { Engine } from 'https://sfztools.github.io/sfizz-webaudio/engine.js';

const engine = await Engine.create({ context, destination }); // both optional; pass destination: null to wire manually
await engine.context.resume(); // call from a user gesture

// Load from a URL (GitHub blob/raw URLs work too)
const info = await engine.load('https://example.com/instrument.sfz', {
  onprogress: ({ files, total, bytes }) => console.log(files, total, bytes),
});

// Or load inline SFZ text relative to a base folder
await engine.load('https://example.com/samples/', {
  text: '<region> sample=snare.flac',
  keepFiles: true, // cache downloaded samples across reloads
});

engine.noteOn(60, 0.8);         // note: 0–127, velocity: 0–1
engine.cc(1, 0.5);              // cc: 0–127, value: 0–1
engine.pitchWheel(0.25);        // -1 to 1 (0 is center)
engine.aftertouch(0.5);         // 0–1
engine.polyAftertouch(60, 0.5); // note: 0–127, value: 0–1
engine.noteOff(60, 0);          // note: 0–127, velocity: 0–1

engine.volume.gain.value = 0.5; // GainNode connected to engine.node
engine.close();
```

`Engine` exposes `onvoices`, `onkeyswitch`, `ontrigger` (enabled via `engine.setTrace(true)`), and `onfail` callbacks, and `engine.load()` returns `{ loaded, regions, unknownOpcodes, keys, keyswitches, keyswitch, controls, missing }`.

## Link to an instrument

No page is needed to share a whole instrument. Give the address of its SFZ file to the instrument player:

```
https://sfztools.github.io/sfizz-webaudio/player.html?sfz=https://github.com/studiorack/avl-drumkits/blob/main/Black_Pearl_5pc.sfz
```

To share an inline SFZ snippet without hosting a file, link to the playground with `sfz` (plain URL-encoded text) or `z` (`deflate-raw` + base64url compressed text) in either the query string or the `#` fragment. Fragment links stay in the browser and avoid server URL length limits, and the **Copy link** button generates them automatically:

```
https://sfztools.github.io/sfizz-webaudio/playground.html?sfz=%3Cregion%3E%20sample%3D*saw%20cutoff%3D800
https://sfztools.github.io/sfizz-webaudio/playground.html#z=…
```

The playground also forwards optional `base`, `keys`, `labels`, `log`, and `readonly` parameters to `<sfizz-player>`. When a parameter appears in both the query string and the fragment, the fragment takes precedence.

## Self-hosting

The `https://sfztools.github.io/sfizz-webaudio/` URL tracks `main`. To pin a version or serve from your own host, copy the built files from `build/site` (or the `www` branch) into one folder:

- **Engine only**: `engine.js`, `processor.js`, `sfizz.js`, `sfizz.wasm`
- **With `<sfizz-player>`**: add `sfizz-player.js`, `sfizz-player.css`, `editor.js`, `keyboard.js`, `midi.js`

(`index.html`, `player.html`, `player.js`, `playground.html`, `playground.js`, and `page.css` are only for the demo site.)

## Limits

- The samples are loaded in full before the instrument plays, and take more memory than their files. This suits drum kits and small instruments better than those of several gigabytes.
- The site of the samples has to allow [the other sites to read them](https://developer.mozilla.org/en-US/docs/Web/HTTP/CORS). GitHub does.
- Most sites tell apart upper and lower case in the names of the files, so an instrument that mixes them up misses some samples. The player lists them.
- MIDI needs a browser with [Web MIDI](https://caniuse.com/midi).

## Build

Install the [Emscripten SDK](https://emscripten.org/docs/getting_started/downloads.html), version 7.0.5, and activate it. Then:

```sh
emcmake cmake -S . -B build -G Ninja
cmake --build build
npm start
```

The site is in `build/site`, and `npm start` serves it on <http://localhost:8000>.
To build with a local copy of sfizz, add `-DCPM_sfizz_SOURCE=/path/to/sfizz`.

To run the tests, which play the site in a browser:

```sh
npm install
npx playwright install chromium
npm test
```

| File | Role |
| :--- | :--- |
| `src/engine.cpp` | The functions around sfizz that the audio thread calls |
| `web/processor.js` | Runs sfizz on the audio thread |
| `web/engine.js` | Downloads the files, and talks to the audio thread |
| `web/sfizz-player.js` | The `<sfizz-player>` element |
| `web/editor.js`, `web/keyboard.js`, `web/midi.js` | The SFZ text, the piano keyboard, and the MIDI devices of the player |
| `web/index.html`, `web/player.html`, `web/playground.html`, `web/playground.js` | The three pages of the site |

A change on `main` is published to GitHub Pages through the `www` branch.

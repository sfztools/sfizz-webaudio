# sfizz on the web

Plays [SFZ](https://sfzformat.com) instruments in web pages with [sfizz](https://github.com/sfztools/sfizz), compiled to WebAssembly.

- **Examples in a page**: <https://sfztools.github.io/sfizz-webaudio/> shows SFZ text that can be changed and played, with a keyboard and the controls of the example.
- **Whole instruments**: <https://sfztools.github.io/sfizz-webaudio/player.html> loads an SFZ file and its samples from the web, and plays it with a MIDI keyboard.

It is a set of static files, so any host works, GitHub Pages included. No special HTTP header is needed.

## Add a player to a page

```html
<script type="module" src="https://sfztools.github.io/sfizz-webaudio/sfizz-player.js"></script>

<sfizz-player><pre>
&lt;region&gt; sample=*saw cutoff=500 cutoff_cc1=6000
</pre></sfizz-player>
```

Write `<` and `>` as `&lt;` and `&gt;`. Without JavaScript, the page shows the text of the `<pre>`.

In Markdown, only the script is needed. The code blocks with the language `sfz-play` become players:

````markdown
```sfz-play
<region> sample=*saw cutoff=500 cutoff_cc1=6000
```
````

Nothing is downloaded, other than the scripts, until the visitor presses Play or a key.

| Attribute | Description |
| :--- | :--- |
| `base` | The folder of the samples and the included files. It is the folder of the page by default. |
| `src` | The address of an SFZ file, to play it instead of a text. |
| `keys` | The lowest and the highest key to show, such as `36-60`. They are chosen from the instrument by default. |
| `readonly` | Prevents the changes to the text. |

`base` and `src` can be addresses on GitHub, such as `https://github.com/owner/repository/blob/main/instrument.sfz`. An address cannot be in the SFZ text itself, where `//` starts a comment.

The player follows the light or dark [`color-scheme`](https://developer.mozilla.org/en-US/docs/Web/CSS/color-scheme) of the page.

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
| `src/engine.cpp` | The functions around sfizz, and the search for the files of an instrument |
| `web/processor.js` | Runs sfizz on the audio thread |
| `web/engine.js` | Downloads the files, and talks to the audio thread |
| `web/sfizz-player.js` | The `<sfizz-player>` element |
| `web/index.html`, `web/player.html` | The two pages of the site |

A change on `main` is published to GitHub Pages through the `www` branch.

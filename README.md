# Curdle

Guess the five-letter word in six tries. Every miss lowers a lemon slice toward
a glass of milk; run out of guesses and the milk curdles. A new word is picked
on every page load.

## Run it locally

No install or build is needed: it is plain HTML, CSS and JavaScript modules.
Modules need to be served over HTTP (opening `index.html` as a file won't work):

```sh
python3 -m http.server 5199 --directory public   # then open http://localhost:5199
# or: npm start   (uses npx serve on port 5173)
```

To try it on a phone on the same Wi-Fi, open `http://<your-mac's-ip>:5199`.

## Tests

```sh
npm test    # node --test: scoring rules, stats, word lists
```

## Layout

| Path | What it is |
| --- | --- |
| `public/` | Everything that gets deployed |
| `public/js/game.js` | Pure game rules (scoring, stats, share text), tested |
| `public/js/app.js` | UI: board, keyboard, glass-of-milk scene, dialogs |
| `public/js/words.js` | Generated word lists. Do not edit by hand |
| `scripts/answers.txt` | Hand-picked answer words (common words only) |
| `scripts/build-words.mjs` | Rebuilds `words.js`: `npm run words` |
| `public/sw.js` | Service worker: caches the game so the installed app works offline |
| `public/manifest.webmanifest` | App name, icons and colours for installing to a home screen |
| `public/fonts/` | Fredoka (SIL Open Font License), self-hosted so offline works |
| `scripts/og-image.html` | Source for the link-preview image and app icons: `npm run images` |
| `render.yaml` | Render Blueprint for a static site, including security headers |

### Word lists

Answers are hand-picked so nobody loses to an obscure word. Valid guesses come
from the macOS system dictionary (`/usr/share/dict/words`) plus generated
plurals, since that dictionary has none. Regenerating the lists therefore needs
a Mac (or another machine with that file); the generated `words.js` is
committed, so deploying does not.

### Testing aids

- `?word=lemon` fixes the answer.
- `?guesses=crane,shout` plays those guesses instantly on load, which is
  handy for checking each scene state.

Stats are stored in the browser (`localStorage`). Refreshing mid-game gives a new
word and is not counted as a loss.

## Install as an app

Curdle is a PWA, so it can live on a home screen and play offline.

- **iPhone (Safari):** Share button → **Add to Home Screen**.
- **Android (Chrome):** menu → **Add to Home screen** / **Install app**.

The service worker fetches from the network first and falls back to its cache,
so a new deploy shows up the next time the app is opened online. If you add a
file the game needs offline, list it in `PRECACHE` in `public/sw.js` and bump
`VERSION`.

## Deploy to Render

1. Push this folder to a GitHub repo.
2. In Render: **New → Blueprint**, pick the repo. `render.yaml` sets up a
   static site publishing `public/`.

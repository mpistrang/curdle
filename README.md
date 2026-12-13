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
npm test              # node --test: scoring rules, stats, word lists, client modules
npm run test:server   # the collab server (needs: npm install --prefix server)
```

## Layout

| Path | What it is |
| --- | --- |
| `public/` | Everything that gets deployed |
| `public/js/game.js` | Pure game rules (scoring, stats, share text), tested |
| `public/js/app.js` | UI: board, keyboard, glass-of-milk scene, dialogs |
| `public/js/collab.js` | Collab connection (Socket.IO client): create/join/rejoin rooms |
| `public/js/collab-ui.js` | "Play together" sheet and in-room bar |
| `public/js/remote.js` | Plans how a server view changes the board (`app.js` draws it), tested |
| `public/js/identity.js` | Anonymous per-browser player id and name |
| `public/js/config.js` | Which collab server URL to use (local, LAN or hosted) |
| `public/js/words.js` | Generated word lists. Do not edit by hand |
| `public/js/vendor/` | Vendored Socket.IO client: `npm run vendor` |
| `server/` | Collab server (Node, Express, Socket.IO, optional Redis store) and its tests |
| `scripts/answers.txt` | Hand-picked answer words (common words only) |
| `scripts/build-words.mjs` | Rebuilds `words.js`: `npm run words` |
| `public/sw.js` | Service worker: caches the game so the installed app works offline |
| `public/manifest.webmanifest` | App name, icons and colours for installing to a home screen |
| `public/fonts/` | Fredoka (SIL Open Font License), self-hosted so offline works |
| `scripts/og-image.html` | Source for the link-preview image and app icons: `npm run images` |
| `render.yaml` | Render Blueprint: the static site (with security headers) and the collab server |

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

## Play together

Up to four people can play the same word from different devices. Solo play is
unchanged and stays fully offline; "Play together" needs the collab server.

In a room the screen stays as simple as solo: the glass, the board and the
keyboard, plus one line with the room code and everyone's names and one banner
saying whose turn it is. Turns change hands by tapping names; a small tip in
the banner says so until you close it with its ×. **Take turns**:
one person types at a time; on your turn, tap someone's name to pass to them
(only people who are here); on someone else's turn, tap your own name to take
over. With two players the turn also passes on its own after each guess.
**Free for all**: everyone types into the same row at once, and anyone can
press Enter. Everything else is in the people-icon menu: share the game, switch
between Take turns and Free for all (everyone sees a note saying who switched),
change your name, or leave. While you're waiting alone, the banner has its own
Share button. Notes also say when someone joins, leaves or comes back.

Two Render services: the static site (`curdle`) and a small Node web service
(`curdle-collab`, in `server/`) that owns each room's game over Socket.IO.
Rooms live in the server's memory; Redis is optional (see "Keeping rooms
longer").

### Run it locally

```sh
npm install --prefix server
npm start --prefix server      # collab server on http://localhost:3001
python3 -m http.server 5199 --directory public
```

- Serve the site from a default allowed origin (`localhost:5173`,
  `localhost:5199` or `127.0.0.1:5199`), or set `ALLOWED_ORIGINS` to match
  (e.g. a phone on the LAN: `ALLOWED_ORIGINS=http://192.168.1.20:5199`).
- `public/js/config.js` points `localhost`, `127.0.0.1` and LAN hosts at port
  3001 on the same machine; any other host uses the hosted server.
- Without `REDIS_URL` the server keeps rooms in memory (lost on restart).
- After upgrading Socket.IO in `server/`, run `npm run vendor` to refresh the
  copy in `public/js/vendor/`.

### Server environment variables

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3001` | Port to listen on (Render sets this) |
| `ALLOWED_ORIGINS` | the three local origins above | Comma-separated origins allowed to connect. Production: `https://curdle.onrender.com` |
| `REDIS_URL` | unset (in-memory) | Optional Redis connection URL (`redis://` or `rediss://`). Set in the Render dashboard, never in git |
| `ROOM_TTL_SECONDS` | `604800` (7 days) | With Redis, a room expires this long after its last move |

### Deploying on Render

1. Create the Blueprint from `render.yaml`; it makes both services.
2. No Redis is needed: the server keeps rooms in memory. See "Keeping rooms
   longer" to add it.
3. If the service name or URL differs from `curdle-collab.onrender.com`, update
   `HOSTED_URL` in `public/js/config.js` and `connect-src` in `render.yaml`.
4. Check that `ALLOWED_ORIGINS` (set in `render.yaml` to
   `https://curdle.onrender.com`) is the static site's exact URL: scheme and
   host, no trailing slash. The server refuses connections from any other
   origin, so if the site's URL changes (rename, custom domain), change it
   along with `HOSTED_URL` and `connect-src`.

### Free-tier caveats

- The web service sleeps after 15 minutes idle; the first request afterwards
  is a cold start of about a minute. The UI shows "Waking up the game server…"
  meanwhile.
- So a forgotten open tab doesn't keep it awake, the page hangs up after
  5 minutes hidden or 30 minutes with nothing happening, and shows "Paused —
  tap to carry on". Any key or tap rejoins the same room.
- Free web services get 750 instance hours a month, shared across the workspace.
- Without Redis, a room is lost whenever the server stops: about 15 minutes
  after everyone leaves (or their tabs pause), on every deploy, and when
  Render restarts the service. Players see "That game has ended" and start a
  new one. That is an accepted tradeoff (launched this way on purpose).

### Keeping rooms longer

To let players come back to a room hours or days later, give `curdle-collab`
a `REDIS_URL` in the Render dashboard; no code change is needed. Rooms are
stored under `curdle:room:<CODE>` and expire after `ROOM_TTL_SECONDS`.

Curdle deliberately doesn't share another project's Redis. A separate option
is an Upstash Redis free database (its `rediss://` URL works as is; pick a
region near the service). Note that Render allows only one free Key Value per
workspace, and free Key Value loses its data on restart.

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
   static site publishing `public/` and the `curdle-collab` server. See
   "Play together" for its settings.

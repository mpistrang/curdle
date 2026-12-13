# Curdle collab mode: design

Date: 2026-12-12. Status: draft, awaiting approval.

## Intent

Let two people play the same Curdle word together from different places. The
picture to design for: **a kid playing with their grandparents remotely, for fun**,
probably while on a call. Ease of joining and a game that survives flaky
connections matter more than features.

Collab is an optional mode. Turning it off (or never turning it on) leaves
today's solo game exactly as it is, including offline play in the installed app.

## Goals

- Start a shared game in one tap; share it as a link (native share sheet on
  phones, copy on desktop) or as a short room code that can be read aloud.
- Join with the link, or by typing the code into "Join a game".
- Ask for a name the first time someone enters collab mode, and only then; the
  name can be changed later.
- Make whose turn it is unmistakable, and let the turn holder pass it on.
- Survive phones locking, Wi-Fi drops and server restarts without losing the game
  or the turn.

## Non-goals

- More than two players, spectators, chat, voice or video (they bring their own call).
- Accounts or logins.
- Collab stats. Collab games are not recorded in either player's personal stats.

## Anti-goals (a failure even if it technically works)

- Solo play becomes slower to load or stops working offline.
- A grandparent has to do anything harder than tap a link and type a name.
- A reconnect loses the game, a seat, or whose turn it is.

## Decided with the user

- **Turn model (B):** the turn holder keeps the keyboard and may make several
  guesses until they choose to pass. The other player watches letters appear live.
- **Joining:** both a share link and a typed room code.
- **Approach:** Node + Socket.IO + Redis on Render, modelled on the user's
  `castle-builder` project, with the changes listed below.
- **Two Render services:** the game stays a static site; collab is a separate
  small web service.

## Approaches considered

1. **Node + Socket.IO + Render Redis (chosen).** Socket.IO's reconnection handles
   flaky connections; Redis keeps sessions across restarts and deploys. Already
   proven in `castle-builder`.
2. **Node + plain WebSockets + Redis.** Lighter, but reconnection and catch-up
   would be hand-written, which is the part most likely to fail on a bad connection.
3. **Socket.IO, in-memory only.** Simplest, but a deploy or a free-tier
   restart wipes games in progress.

**Hosting.** One Node server serving everything (as castle-builder does) was
rejected: Render's free web services sleep when idle, so *solo* players would wait
through a cold start (and the network-first service worker would hang on launch),
and `render.yaml`'s static-site security headers would not apply. Splitting means
only collab pays the cold start.

**Render free tier, verified 2026-12-12** against render.com/docs/free and
render.com/docs/websocket:

- Free web services spin down after 15 minutes with no inbound HTTP requests
  *or WebSocket messages*; waking takes about a minute. WebSockets are supported
  with no maximum duration, but Render may restart a free service at any time, so
  clients must reconnect.
- 750 free instance-hours per workspace per month, shared by all free services
  (castle-builder included). Spun-down services use none. One service kept awake
  all month uses about 744, so the keepalive must run only while a room is active.
- Free Key Value (Redis) loses all its data whenever *it* restarts, and Render may
  restart it at any time. It still protects games from the far more common web
  service spin-downs and deploys; a rare Key Value restart ends games in progress,
  which is acceptable for a casual game. Memory and connection limits are not
  stated on that page.
- **Only one free Key Value per workspace.** If castle-builder already uses it,
  Curdle shares that instance; the `curdle:` key prefix keeps them apart.

## Design

### Architecture

- `public/` stays a static site, unchanged for solo play.
- New `server/` folder: an ES-module Node service (Express for `/api/ping`, plus
  Socket.IO) with its own `package.json`. It imports `public/js/game.js` and
  `public/js/words.js` directly so scoring and the word list are identical on
  both sides.
- **The server owns the game state** for a room: answer, guesses, scores, the turn
  holder's in-progress letters, players, whose turn. Clients send intents; the
  server validates, updates, and broadcasts the new state.
- **The answer is not sent to clients until the game is over** (so it can't be
  peeked at in dev tools).
- Redis via `ioredis`, `REDIS_URL` from the environment, key `curdle:room:<CODE>`,
  expiring 24 hours after the last activity. With no `REDIS_URL` it runs
  in memory with a warning (local development), as castle-builder does. Saves
  happen in the background and do not delay broadcasts.

### Player identity (changed from castle-builder)

Each browser gets a random player ID kept in `localStorage`. Seats belong to
player IDs, not socket connections, so a reconnect gets the same seat and turn.

### Rooms and codes

- Codes are short, easy-to-say, kid-friendly real words (e.g. FROG, MILK, TACO)
  from a fixed list in the server; the server picks one that is not in use.
  Entry is case-insensitive.
- Two seats per room. A third person sees "This game is full."
  *My call:* if a seat's holder is disconnected, a newcomer may take that seat,
  so Grandma can switch from phone to iPad without being locked out.
- Links look like `https://<game-site>/?room=FROG`.

### Turns

- Only the turn holder can type and submit; the server rejects input from the other.
- Each keystroke of the turn holder is broadcast, so the watcher sees letters
  appear live.
- "Pass to <name>" hands the turn over. *My call:* if the turn holder is
  disconnected, the other player sees "Take the turn" so the game can't get stuck.
- *My call:* the room's creator holds the first turn and may start guessing before
  anyone joins.

### Game flow

- Guesses are validated and scored on the server with the existing rules; both
  screens play the same flip animation and lemon/milk scene.
- When the word is solved or lost, both players see the result (the "Copy result"
  share text still works; stats are not recorded). Either player can start the
  next word; they stay in the same room. *My call:* the turn stays where it was.

### UI (client)

- A "Play together" button in the header opens a collab sheet: **Start a game** /
  **Join a game** (code box) and, if no name is set, "What's your name?" first.
- In a room: a big turn banner ("Your turn!" / "Grandma's turn"), the room code
  shown large, a Share button, a "Pass to <name>" button for the turn holder, a
  small here/away dot for each player, and "Leave", which returns to solo play
  with a fresh word.
- Name can be changed from the collab sheet. Names are trimmed and capped (about
  16 characters) and always rendered as text, never HTML.
- Status messages: "Waking up the game server…" (cold start), "Reconnecting…",
  and offline: "Playing together needs the internet" with "Play on my own".

### Offline and the service worker

- The collab client code and Socket.IO client library are loaded only when collab
  is used (dynamic `import()`), so solo play never depends on them.
- Opening a `?room=` link offline loads the cached game (the service worker
  already ignores the query string for page loads), which then shows the
  offline message and the solo option.
- *My call:* vendor the Socket.IO client file into `public/js/vendor/` (version
  pinned to match the server) rather than loading it from the collab server, so
  `script-src 'self'` stays as it is.

### Security

- The collab server accepts connections only from the game's site (an allowed
  origin set by an environment variable, plus localhost for development).
- `render.yaml` CSP: `connect-src` gains the collab server's origin (`https://`
  and `wss://`). Nothing else loosens.
- The server validates every message: room code format, name length and
  characters, letters a–z only, guess in the word list, sender holds the turn.
  A simple per-socket rate limit, as in castle-builder.
- Keepalive: while in a room, the client pings `/api/ping` every 5 minutes (as
  castle-builder does) so the server doesn't sleep mid-game. Unlike
  castle-builder, which pings from connect until the socket closes, stop pinging
  as soon as the player leaves the room, to save free instance-hours.

### Deploy

`render.yaml` gains a second service (Node web service, root `server/`) and a
Render Key Value (Redis) instance wired to it through `REDIS_URL`. The static
site is unchanged apart from the CSP addition.

## Constraints

- No build step for the game; plain ES modules as today.
- Free Render tier for both services and Redis.
- Existing `node --test` suite keeps passing; solo behaviour unchanged.

## Left to the builder

- Exact socket event names and message shapes.
- How the client finds the collab server URL (for example a small config module
  that picks localhost in development and the Render URL in production).
- The room-code word list, and its size.
- Visual styling of the collab sheet and banner, within the existing look.
- How to split client code (e.g. `public/js/collab.js`) and server modules.
- Tests: room/turn logic as pure functions tested with `node --test`; a manual
  two-browser check for the live parts.

# Collab Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two people play the same Curdle word from different places, taking turns, joined by a link or a spoken room code, while solo and offline play stay exactly as they are.

**Architecture:** The game stays a static site in `public/`. A new Node service in `server/` (Express + Socket.IO + Redis) owns each room's state and broadcasts it; it imports `public/js/game.js` and `public/js/words.js` so rules are identical. The browser loads collab code only on demand (`import()`), and renders server state through a small "remote" path added to `app.js`.

**Tech Stack:** Node 22 (ES modules), Express 4, Socket.IO 4 (server + vendored ESM client), ioredis 5, `node --test`. No build step for the game.

**Spec:** `docs/superpowers/specs/2026-12-12-collab-mode-design.md`

## Global Constraints

- **No git commits or pushes.** The user handles git (global CLAUDE.md). Each task ends with a checkpoint, not a commit.
- Solo play must behave exactly as today, online and offline; `npm test` (existing suite) keeps passing.
- No build step for `public/`; plain ES modules. `script-src 'self'` stays; only `connect-src` gains the collab server origin.
- Never put user-supplied text (names, codes) into `innerHTML`; use `textContent`.
- Two seats per room. Room key `curdle:room:<CODE>`, TTL 24 h (86400 s), refreshed on every save.
- Names: trimmed, max 16 characters. Codes: case-insensitive on entry.
- The answer is never sent to clients while a game is in progress.
- Collab games never call `recordResult` / `saveStats`.
- Keepalive: `GET <COLLAB_URL>/api/ping` every 5 minutes, only while in a room.
- Copy fixed by the spec: "Play together", "Start a game", "Join a game", "What's your name?", "Your turn!", "<name>'s turn", "Pass to <name>", "Take the turn", "Leave", "This game is full.", "Waking up the game server…", "Reconnecting…", "Playing together needs the internet", "Play on my own".

## Review Focus

1. **Typing echo jitter:** the turn holder types fast; older `state` echoes must not overwrite their newer local letters. Pinned in Task 5 (turn holder ignores `current` from server).
2. **State arriving mid-reveal:** a second guess or a pass arrives while the first row is still flipping; the board must not skip or double-animate. Pinned in Task 5 (queue states while `busy`).
3. **Reconnect keeps seat and turn:** a phone locks, the socket drops and comes back with a new socket id. Pinned in Task 3 (same `playerId` rejoins the same seat, turn unchanged).
4. **Opening a `?room=` link offline / collab module not cached:** must show the offline message and a solo option, not a blank or stuck screen. Pinned in Task 6 (`import()` failure and `navigator.onLine === false` paths).
5. **Turn holder disappears:** the other player must be able to continue. Pinned in Task 1 (`takeTurn` allowed only when holder disconnected) and Task 3 (disconnect marks the seat away).

---

## File Structure

| File | Responsibility |
| --- | --- |
| `server/package.json` | Server deps and scripts (`start`, `test`) |
| `server/room.js` | Pure room rules: seats, turns, typing, guesses, new word, public view. No I/O. |
| `server/codes.js` | Room-code word list, `normalizeCode`, `pickCode` |
| `server/store.js` | Persistence: Redis when `REDIS_URL` set, in-memory `Map` otherwise |
| `server/app.js` | `createCollabServer()`: Express + Socket.IO wiring, origin check, rate limit |
| `server/index.js` | Reads env, calls `createCollabServer`, listens |
| `server/test/*.test.js` | Server tests (pure + socket integration) |
| `public/js/identity.js` | Player ID and name in `localStorage` |
| `public/js/config.js` | `COLLAB_URL` for dev vs production |
| `public/js/vendor/socket.io.esm.min.js` | Vendored Socket.IO client (same version as server) |
| `public/js/collab.js` | Connection, events, keepalive, reconnect; no DOM of the game board |
| `public/js/collab-ui.js` | Collab sheet, turn banner, share/pass/take/leave controls |
| `public/js/app.js` | Gains a remote rendering path and input routing; solo path unchanged |
| `public/index.html`, `public/styles.css` | Collab button, sheet, banner markup and styles |
| `render.yaml`, `README.md`, `package.json` | Second service, CSP, docs, scripts |

---

### Task 1: Room rules (pure)

**Files:**
- Create: `server/package.json`, `server/room.js`, `server/codes.js`
- Test: `server/test/room.test.js`, `server/test/codes.test.js`
- Modify: root `package.json` (`"test": "node --test test/"`, add `"test:server": "npm test --prefix server"`)

**Interfaces:**
- Consumes: `scoreGuess`, `MAX_GUESSES`, `WORD_LENGTH` from `public/js/game.js`.
- Produces (all in `server/room.js`; mutating functions change `room` in place and return `null` on success or an error string):
  - `createRoom(code: string, answer: string, now: number) -> Room` where `Room = { code, answer, guesses: string[], scores: string[][], current: string, over: boolean, won: boolean, seats: Array<{ playerId, name, connected } | null> (length 2), turn: 0 | 1 | null, updatedAt: number }`
  - `cleanName(input: unknown) -> string | null` (trim, collapse whitespace, max 16 chars, null if empty)
  - `join(room, playerId, name) -> { seat: 0|1 } | { error: 'full' }` — same `playerId` gets its old seat (name updated, `connected = true`); else first empty seat; else a seat whose holder is `connected === false`; else `'full'`. If `turn === null`, turn becomes the joiner's seat.
  - `setConnected(room, seat, connected: boolean) -> void`
  - `leave(room, seat) -> void` — empties the seat; if it held the turn, turn moves to the other seat if occupied, else `null`.
  - `rename(room, seat, name) -> null | 'bad-name'`
  - `type(room, seat, current) -> null | 'not-your-turn' | 'game-over' | 'bad-input'` (`current` must match `/^[a-z]{0,5}$/`)
  - `guess(room, seat, word, valid: Set<string>) -> null | 'not-your-turn' | 'game-over' | 'too-short' | 'not-a-word'` — on success appends guess and score, clears `current`, sets `over`/`won`.
  - `pass(room, seat) -> null | 'not-your-turn' | 'no-one-to-pass-to'` — clears `current`.
  - `takeTurn(room, seat) -> null | 'holder-is-here'` — allowed when the turn seat is empty or disconnected.
  - `newWord(room, seat, answer) -> null | 'not-over'` — resets guesses, scores, current, over, won; turn unchanged.
  - `publicView(room) -> { code, guesses, scores, current, over, won, answer: string | null, turn, seats: Array<{ name, connected } | null> }` — `answer` is `null` unless `over`; no `playerId`s.
- Produces (`server/codes.js`):
  - `CODE_WORDS: string[]` — 50–80 four-letter, uppercase, kid-friendly words (FROG, MILK, TACO…); no rude or confusable words.
  - `normalizeCode(input: unknown) -> string | null` — uppercase; valid if `/^[A-Z]{4}[2-9]?$/`.
  - `pickCode(isTaken: (code) => Promise<boolean>, random = Math.random) -> Promise<string>` — up to 20 random tries from `CODE_WORDS`; then the same with a digit 2–9 appended.

- [ ] **Step 1: Create `server/package.json`**

`"type": "module"`, `"engines": { "node": ">=22" }`, scripts `start: node index.js`, `test: node --test test/`. Dependencies: `express@^4`, `socket.io@^4`, `ioredis@^5`; devDependency `socket.io-client` at the exact same version as `socket.io`. Run `npm install --prefix server`.

- [ ] **Step 2: Write failing tests** in `server/test/room.test.js`, using a fixed answer `'lemon'` and `valid = new Set(['lemon','crane','melon'])`:

```js
test('creator takes seat 0 and the first turn', () => {
  const r = createRoom('FROG', 'lemon', 0);
  assert.deepEqual(join(r, 'a', 'Kid'), { seat: 0 });
  assert.equal(r.turn, 0);
});
test('same playerId rejoins the same seat and keeps the turn', () => {
  const r = createRoom('FROG', 'lemon', 0); join(r, 'a', 'Kid'); join(r, 'b', 'Grandma');
  setConnected(r, 0, false);
  assert.deepEqual(join(r, 'a', 'Kid'), { seat: 0 });
  assert.equal(r.turn, 0); assert.equal(r.seats[0].connected, true);
});
test('third player is refused while both are connected', () => { /* … */ assert.deepEqual(join(r, 'c', 'X'), { error: 'full' }); });
test('newcomer takes a disconnected seat', () => { /* seat 1 disconnected → join(r,'c','Grandma') → { seat: 1 } */ });
test('only the turn holder can type and guess', () => { assert.equal(type(r, 1, 'cr'), 'not-your-turn'); assert.equal(guess(r, 1, 'crane', valid), 'not-your-turn'); });
test('guess is scored, clears current, and can win', () => { /* guess(r,0,'lemon',valid) → null; r.over && r.won; r.current === '' */ });
test('rejects short and unknown words', () => { assert.equal(guess(r,0,'lem',valid),'too-short'); assert.equal(guess(r,0,'zzzzz',valid),'not-a-word'); });
test('six misses ends the game lost', () => { /* 6× 'crane' → over && !won; 7th → 'game-over' */ });
test('pass moves the turn and clears current', () => { /* type 'me', pass → turn 1, current '' */ });
test('pass with no one else is refused', () => { assert.equal(pass(r, 0), 'no-one-to-pass-to'); });
test('take turn only when the holder is away', () => { assert.equal(takeTurn(r,1),'holder-is-here'); setConnected(r,0,false); assert.equal(takeTurn(r,1),null); assert.equal(r.turn,1); });
test('leaving hands the turn over', () => { leave(r, 0); assert.equal(r.turn, 1); assert.equal(r.seats[0], null); });
test('publicView hides the answer until over and has no player ids', () => {
  assert.equal(publicView(r).answer, null); assert.ok(!JSON.stringify(publicView(r)).includes('"a"'));
  /* after a win */ assert.equal(publicView(r).answer, 'lemon');
});
test('newWord only after the game is over, keeps the turn', () => { /* 'not-over' before; after: guesses [] and turn unchanged */ });
test('cleanName trims, caps at 16, rejects empty', () => { assert.equal(cleanName('  Grandma   Jo '), 'Grandma Jo'); assert.equal(cleanName('x'.repeat(30)).length, 16); assert.equal(cleanName('   '), null); assert.equal(cleanName(42), null); });
test('type rejects non-letters and over-length', () => { assert.equal(type(r,0,'ab1'),'bad-input'); assert.equal(type(r,0,'abcdef'),'bad-input'); });
```

`server/test/codes.test.js`: `normalizeCode(' frog ')` → `'FROG'` (trim allowed), `normalizeCode('frog7')` → `'FROG7'`, `normalizeCode('FR0G')` → `null`, `normalizeCode(null)` → `null`; every `CODE_WORDS` entry matches `/^[A-Z]{4}$/` and the list has no duplicates; `pickCode(async () => false)` returns a `CODE_WORDS` entry; `pickCode(async c => c.length === 4)` returns a 5-character code ending in 2–9.

- [ ] **Step 3: Run** `npm test --prefix server` — Expected: FAIL (modules not found).
- [ ] **Step 4: Implement `server/room.js` and `server/codes.js`** to the interfaces above. `guess` uses `scoreGuess` from `../public/js/game.js`.
- [ ] **Step 5: Run** `npm test --prefix server` and `npm test` — Expected: all PASS.
- [ ] **Step 6: Checkpoint** — stop; user reviews and commits.

---

### Task 2: Store (Redis or memory)

**Files:**
- Create: `server/store.js`
- Test: `server/test/store.test.js`

**Interfaces:**
- Produces: `createStore({ redisUrl?: string, ttlSeconds = 86400 }) -> { get(code): Promise<Room|null>, save(room): Promise<void>, exists(code): Promise<boolean>, close(): Promise<void> }`. With no `redisUrl`, uses a `Map` and logs one warning `REDIS_URL not set: rooms are kept in memory only`. Redis: `SET curdle:room:<CODE> <json> EX ttl`. Redis errors are logged and swallowed (`get` → `null`, `save` → resolves).

- [ ] **Step 1: Write failing tests** (memory store only): save then get returns an equal room; `exists` true after save and false for an unknown code; `get` of unknown code → `null`; the stored copy is independent (mutating the original after save does not change `get`).
- [ ] **Step 2: Run** `npm test --prefix server` — Expected: FAIL.
- [ ] **Step 3: Implement `createStore`** (store JSON strings in the `Map` too, so both backends behave the same).
- [ ] **Step 4: Run** `npm test --prefix server` — Expected: PASS.
- [ ] **Step 5: Checkpoint.**

---

### Task 3: Socket server

**Files:**
- Create: `server/app.js`, `server/index.js`
- Test: `server/test/app.test.js`

**Interfaces:**
- Consumes: Task 1 and Task 2 exports; `ANSWERS`, `VALID` from `../public/js/words.js`; `pickAnswer` from `../public/js/game.js`.
- Produces: `createCollabServer({ store, allowedOrigins: string[] }) -> { httpServer, io, close(): Promise<void> }`.
- HTTP: `GET /api/ping` → `200 pong`, with `Access-Control-Allow-Origin` for allowed origins.
- Socket.IO `cors.origin` = `allowedOrigins`. **Events** (client → server, all with an ack callback `(res) => …` where `res` is `{ ok: true, … }` or `{ error: string }`):
  - `create { playerId, name }` → ack `{ ok, code, seat, view }`
  - `join { code, playerId, name }` → ack `{ ok, seat, view }` or `{ error: 'no-such-room' | 'full' | 'bad-name' | 'bad-code' }`
  - `type { current }`, `guess { word }`, `pass`, `take`, `new-word`, `rename { name }`, `leave` → ack `{ ok }` or `{ error }`
- Server → room: `state` with `publicView(room)` after every successful change (including `type`). The socket's `playerId`, `code`, `seat` live in `socket.data`.
- Saves to the store after every change except `type`. In-memory `Map` of loaded rooms; on miss, `store.get`.
- On disconnect: `setConnected(room, seat, false)` and broadcast, unless another live socket has the same `playerId` in that room.
- Rate limit: drop events beyond 40 per 2 s per socket (ack `{ error: 'slow-down' }`).
- `server/index.js`: `PORT` (default 3001), `REDIS_URL`, `ALLOWED_ORIGINS` (comma list; default `http://localhost:5173,http://localhost:5199,http://127.0.0.1:5199`).

- [ ] **Step 1: Write failing integration tests** using `socket.io-client` against `createCollabServer({ store: createStore({}), allowedOrigins: ['http://test'] })` on port 0, with a helper `emit(sock, event, payload)` returning the ack as a promise and `nextState(sock)`:
  - create → ack has a valid code, `seat: 0`, `view.answer === null`.
  - second client joins with that code → both receive `state` with two seats.
  - `type { current: 'cr' }` from seat 0 → seat 1 receives `state.current === 'cr'`; same from seat 1 → ack `{ error: 'not-your-turn' }`.
  - guess a valid word → both receive `state` with one guess; `answer` still `null`.
  - third client join → `{ error: 'full' }`; join unknown code → `{ error: 'no-such-room' }`; join `'fr0g'` → `{ error: 'bad-code' }`.
  - **reconnect:** seat 0 disconnects → seat 1 gets `state` with `seats[0].connected === false`; a new client joins with seat 0's `playerId` → ack `seat: 0`, turn unchanged.
  - `pass` → `state.turn === 1`.
  - origin check: a client with `extraHeaders: { origin: 'http://evil' }` fails to connect (or the test asserts `cors.origin` config if header spoofing isn't possible in Node; state which in the test name).
  - `GET /api/ping` → `pong`.
- [ ] **Step 2: Run** `npm test --prefix server` — Expected: FAIL.
- [ ] **Step 3: Implement `server/app.js` and `server/index.js`.** For a new room's answer use `pickAnswer(ANSWERS)`; `pickCode(code => store.exists(code) || rooms.has(code))`.
- [ ] **Step 4: Run** `npm test --prefix server` — Expected: PASS.
- [ ] **Step 5: Manual smoke:** `npm start --prefix server` → `curl localhost:3001/api/ping` prints `pong`, and the log shows the in-memory warning.
- [ ] **Step 6: Checkpoint.**

---

### Task 4: Client plumbing (no UI)

**Files:**
- Create: `public/js/identity.js`, `public/js/config.js`, `public/js/vendor/socket.io.esm.min.js`, `public/js/collab.js`
- Modify: root `package.json` (script `"vendor": "mkdir -p public/js/vendor && cp server/node_modules/socket.io-client/dist/socket.io.esm.min.js public/js/vendor/"`)

**Interfaces:**
- `identity.js`: `getPlayerId() -> string` (creates with `crypto.randomUUID()`, key `curdle-player-id`), `getName() -> string | null`, `setName(name: string) -> void` (key `curdle-name`). Storage failures fall back to an in-memory value for the page's lifetime.
- `config.js`: `export const COLLAB_URL` — `http://<location.hostname>:3001` when hostname is `localhost`, `127.0.0.1` or a private LAN address (`/^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./`); else `https://curdle-collab.onrender.com` (confirm the real URL after deploy, Task 7).
- `collab.js` (imports the vendored client): `connect(handlers) -> Collab`, where `handlers = { onState(view), onStatus(status: 'connecting' | 'waking' | 'connected' | 'reconnecting' | 'offline'), onError(code) }` and `Collab = { mySeat: number | null, code: string | null, create(name): Promise<ack>, join(code, name): Promise<ack>, type(current), guess(word): Promise<ack>, pass(), take(), newWord(), rename(name), leave(), disconnect() }`.
  - Socket.IO options: `transports: ['websocket', 'polling']`, `reconnection: true`, `reconnectionAttempts: Infinity`, `reconnectionDelayMax: 5000`.
  - Status `'waking'` if not connected within 2 s of starting; `'offline'` when `navigator.onLine === false` or on the window `offline` event; `'reconnecting'` on disconnect after having connected.
  - On every (re)connect while `code` is set: re-emit `join { code, playerId, name }` (the castle-builder pattern).
  - Keepalive: `fetch(COLLAB_URL + '/api/ping', { mode: 'no-cors' })` every 300000 ms, started on a successful create or join, cleared on `leave()`/`disconnect()`.

- [ ] **Step 1:** Run `npm run vendor`; confirm the file exists and starts with an ES `export` (if the package doesn't ship `dist/socket.io.esm.min.js` at this version, stop and report rather than loading from a CDN).
- [ ] **Step 2: Implement** the three modules to the interfaces above.
- [ ] **Step 3: Manual check:** run the server (`npm start --prefix server`) and the site (`python3 -m http.server 5199 --directory public`); in the browser console on `localhost:5199`: `const c = (await import('/js/collab.js')).connect({ onState: console.log, onStatus: console.log, onError: console.log }); await c.create('Kid')` logs an ack with a code and a `state`. A second tab with `join(code, 'Grandma')` makes both tabs log `state` with two seats.
- [ ] **Step 4: Checkpoint.**

---

### Task 5: Remote rendering in `app.js`

**Files:**
- Modify: `public/js/app.js`

**Interfaces:**
- Produces (exported from `app.js` for `collab-ui.js`):
  - `enterRemote(sender: { type(current), guess(word): Promise<ack> }, mySeatGetter: () => number | null) -> void` — switches input routing to the server.
  - `applyRemoteState(view) -> void` — renders a server view.
  - `exitRemote() -> void` — back to solo with a fresh `newGame()`.
- Refactor, no behaviour change in solo: extract the tile-flip part of `submit()` into `revealRow(rowIndex, guess, score, { instant }) -> Promise<void>` (resolves after `REVEAL_TIME`, or immediately when instant / reduced motion), and the ending into `finish(won, row, instant, { record = true })`.

Behaviour in remote mode:
- `handleKey`: if it isn't my turn (`view.turn !== mySeat`), ignore input (`toast('Wait for your turn')` at most once per 2 s). If it is: edit `state.current` locally as today and call `sender.type(state.current)`; on Enter, call `sender.guess(word)`; on an error ack, use `reject()` with copy `{ 'too-short': 'Not enough letters', 'not-a-word': 'Not in the word list' }`.
- `applyRemoteState(view)`: if `busy`, store the view as `pending` and apply it when the reveal finishes (latest wins). Otherwise: reveal any rows in `view.guesses` beyond `state.guesses.length` in order with `revealRow`; set `state.answer` only when `view.answer` is non-null; update `state.current` **only if it isn't my turn** (the turn holder's local letters win); repaint the current row, keyboard and scene step; when `view.over` becomes true, call `finish(view.won, row, false, { record: false })`; when `view.guesses` is shorter than `state.guesses` (new word), rebuild the board and reset the scene.
- The result dialog in remote mode hides the stats block (add `id="stats-block"` around stat row + distribution in `index.html`) and shows "New word" (calls `collab.newWord()` through a callback set by `enterRemote`) and "Copy result".
- `?word=` and `?guesses=` aids stay solo-only.

- [ ] **Step 1:** Refactor `submit()`/`finish()` into `revealRow`/`finish(…, { record })`; run `npm test`; manual check that solo play (win, loss, `?guesses=crane,shout`) looks and records stats exactly as before.
- [ ] **Step 2:** Add `enterRemote`, `applyRemoteState`, `exitRemote` and the remote branch of `handleKey`.
- [ ] **Step 3: Manual check** with two tabs and the Task 4 console harness wired to `enterRemote`/`applyRemoteState`: letters appear live in the watcher tab; a guess flips on both; typing fast in the turn holder's tab never loses letters (Review Focus 1); submitting two guesses quickly reveals both rows in order on the watcher's tab (Review Focus 2); a win shows the result dialog with no stats and stats in `localStorage` unchanged.
- [ ] **Step 4: Checkpoint.**

---

### Task 6: Collab UI

**Files:**
- Create: `public/js/collab-ui.js`
- Modify: `public/index.html`, `public/styles.css`, `public/js/app.js` (header button wiring + `?room=` on load)

**Interfaces:**
- Consumes: `connect` (Task 4), `enterRemote`/`applyRemoteState`/`exitRemote` (Task 5), `getName`/`setName` (Task 4).
- Produces: `openCollab({ code?: string }) -> Promise<void>` exported from `collab-ui.js`. `app.js` calls it with a dynamic `import('./collab-ui.js')` from the "Play together" button and on load when `?room=` is present (code passed through `normalizeCode`-equivalent client check `/^[A-Za-z]{4}[2-9]?$/`).

UI pieces (all text via `textContent`):
- **Header:** a third icon button `id="collab-btn"`, `aria-label="Play together"`.
- **Collab sheet** (`<dialog id="collab" class="sheet">`), states:
  1. *Name:* "What's your name?" input (maxlength 16) + Continue. Shown first whenever `getName()` is null.
  2. *Choose:* "Start a game" (primary) / "Join a game" with a code input; also "Change name". Skipped when opened from a `?room=` link (go straight to joining).
  3. *Waking:* "Waking up the game server…" with "This can take up to a minute."
  4. *Offline:* "Playing together needs the internet" + "Play on my own" (closes, stays solo).
  5. *Errors:* `full` → "This game is full."; `no-such-room` → "We couldn't find that game. Check the code?"
- **In-room bar** (above the board, hidden in solo): turn banner ("Your turn!" / "<name>'s turn"; "Waiting for someone to join…" when the other seat is empty), room code shown large ("Room FROG"), a here/away dot per player, buttons **Share**, **Pass to <name>** (only for the turn holder with someone to pass to), **Take the turn** (only when the holder is away), **Leave**.
- **Share:** `navigator.share({ title: 'Curdle', text: 'Play Curdle with me! Room <CODE>', url })` when available, else copy the URL and `toast('Link copied')`. URL is `location.origin + '/?room=' + code`.
- After a successful create/join, `history.replaceState` puts `?room=<CODE>` in the address bar; **Leave** removes it and calls `exitRemote()`.
- If `import('./collab-ui.js')` (or its imports) fails, or `navigator.onLine === false` at start, `app.js` shows the offline state without loading the module: put a minimal `<dialog id="collab-offline">` in `index.html` with the copy above (Review Focus 4).
- Styles: reuse `.sheet`, `.btn`, `.btn.primary` and the colour tokens; the banner uses `--lemon` for "Your turn!" and `--sky-deep` otherwise; nothing that shifts the board on small phones (check 375×667).

- [ ] **Step 1:** Add markup, styles, `collab-ui.js`, and the `app.js` wiring.
- [ ] **Step 2: Manual check (two browsers, server + static site running):** fresh profile → "Play together" asks for a name first; Start → room code shown, Share copies a link; open the link in the second browser → name prompt, then straight into the game; banner correct on both; Pass and Take work; close the turn holder's tab → the other sees them as away and gets "Take the turn"; reopen the link → same seat back; third browser → "This game is full."; Leave → solo, URL clean, a solo game still records stats.
- [ ] **Step 3: Offline check:** with DevTools offline, open `localhost:5199/?room=FROG` → offline message with "Play on my own"; solo still plays (Review Focus 4). Stop the server mid-game → "Reconnecting…", restart → game resumes with board intact.
- [ ] **Step 4:** `npm test` and `npm test --prefix server` pass.
- [ ] **Step 5: Checkpoint.**

---

### Task 7: Deploy config and docs

**Files:**
- Modify: `render.yaml`, `README.md`, `public/sw.js` (only `VERSION` bump to `curdle-v2`)

**Interfaces:** none new.

- [ ] **Step 1: `render.yaml`** — add a service:

```yaml
  - type: web
    name: curdle-collab
    runtime: node
    plan: free
    buildCommand: npm ci --prefix server
    startCommand: node server/index.js
    healthCheckPath: /api/ping
    envVars:
      - key: NODE_VERSION
        value: "22"
      - key: ALLOWED_ORIGINS
        value: https://curdle.onrender.com
      - key: REDIS_URL
        sync: false   # set in the dashboard: see README
```

  and change the static site's CSP `connect-src 'self'` to `connect-src 'self' https://curdle-collab.onrender.com wss://curdle-collab.onrender.com`. Leave every other header untouched.
- [ ] **Step 2: Redis — decide with the user** once Render is connected: if castle-builder already has the account's one free Key Value, set `REDIS_URL` to that instance's URL (`curdle:` prefix keeps data apart); otherwise add a `type: keyvalue`, `plan: free` entry and wire `REDIS_URL` with `fromService`. Verify whether a free web service can reach the internal Key Value URL or needs the external one (Render docs say free services can't *receive* private traffic; outbound is unconfirmed).
- [ ] **Step 3: README** — new "Play together" section: how it works (two services), local dev (`npm install --prefix server`, `npm start --prefix server`, static site on 5199), `npm run vendor` after upgrading Socket.IO, env vars, the free-tier notes from the spec (cold start, 750 h, Key Value data loss), and update the Layout table.
- [ ] **Step 4:** Bump `VERSION` in `sw.js` so installed apps pick up the new `app.js` promptly.
- [ ] **Step 5:** `npm test` and `npm test --prefix server` pass; validate YAML with `npx --yes js-yaml render.yaml`.
- [ ] **Step 6: Checkpoint.** Deploying (pushing, creating Render services) is the user's call.

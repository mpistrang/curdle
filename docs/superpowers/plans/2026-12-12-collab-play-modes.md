# Collab Play Modes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a switchable "Free for all" mode (both keyboards edit one shared row) and make "Take turns" auto-pass after each accepted guess.

**Architecture:** Pure rules in `server/room.js` gain `mode`, per-key edits and auto-pass; `server/app.js` wires two new events (`key`, `mode`); the client adds `key`/`setMode` to `collab.js`, a free-mode branch in `app.js` input and `remote.js` planning, and a mode switch in the room bar (`collab-ui.js`).

**Tech Stack:** Node 22 ES modules, Socket.IO 4.8.4, `node --test`, plain browser ES modules (no build step).

**Spec:** `docs/superpowers/specs/2026-12-12-collab-play-modes-design.md` (and the original `2026-12-12-collab-mode-design.md` for context).

## Global Constraints

- Solo play unchanged; all existing tests keep passing (root `npm test`, server `npm test --prefix server`).
- Take-turns typing keeps today's `type` (full-row) path; only Free for all uses per-key `key` events.
- textContent only for names; no inline styles/scripts in HTML strings (CSP `script-src 'self'; style-src 'self'`).
- Copy (exact): "Take turns", "Free for all", "Playing together", "<name> switched to Free for all", "<name> switched to Take turns".
- New rooms start in `'turns'`. A room object without `mode` is treated as `'turns'`.
- Commits on this branch are approved; never push.

## Review Focus

1. **Both typing at once in Free for all** — letters from both players all land, in arrival order; neither screen permanently diverges from the server row. Pinned in Task 3 (`remote.js` adopts server row once no own keys are in flight) and Task 4 (two-browser check).
2. **Enter racing own keys** — pressing Enter right after typing must guess the full row, not a stale shorter one. Pinned in Task 3 (Enter waits for in-flight key acks).
3. **Switching mode mid-typing / mid-reveal** — no lost board state, no stuck "busy". Pinned in Task 4 browser check.
4. **Auto-pass when the other player is away or absent** — turn stays with the guesser. Pinned in Task 1.
5. **A stale client still sending `type` after the room switched to Free for all** (or `key` in Take turns out of turn) — rejected cleanly, no crash. Pinned in Tasks 1–2.

---

### Task 1: Room rules for modes

**Files:** Modify `server/room.js`; Test `server/test/room.test.js`.

**Interfaces (produces):**
- `createRoom(...)` adds `mode: 'turns'`, `modeBy: null`.
- `setMode(room, seat, mode) -> null | 'bad-mode'` — `mode` must be `'turns'` or `'free'`; sets `room.mode`, `room.modeBy = seat`; switching to `'turns'` sets `room.turn = seat`. Setting the current mode again is a no-op success (doesn't change `modeBy` or `turn`).
- `key(room, seat, k) -> null | 'game-over' | 'not-your-turn' | 'bad-input'` — `k` is one of `a`–`z` or `'Backspace'`; letters append when `current.length < 5` (else no-op success), Backspace removes the last letter (no-op on empty). In `'turns'` mode only the turn holder may key; in `'free'` anyone seated.
- `type(...)` returns `'free-mode'` when `room.mode === 'free'`.
- `guess(room, seat, word, valid)`: in `'free'` mode any seat may guess and the word used is `room.current` (the `word` argument is ignored); in `'turns'` mode unchanged, plus **auto-pass**: after an accepted guess that doesn't end the game, if the other seat is occupied and `connected`, `room.turn = other`.
- `pass`, `takeTurn` return `'free-mode'` in `'free'` mode.
- `publicView` adds `mode` (default `'turns'` when missing) and `modeBy`.

- [ ] **Step 1: Failing tests** (examples; same style as existing room tests):
  - new room `mode === 'turns'`, `modeBy === null`; publicView exposes both.
  - turns: accepted guess passes to a connected other player; stays when other is away (`connected:false`); stays when no other seat; no pass when the guess wins or is the 6th miss; rejected word (`not-a-word`) doesn't pass.
  - `setMode(r, 1, 'free')` → mode free, modeBy 1; `setMode(r, 0, 'turns')` → turn 0, modeBy 0; `setMode(r, 0, 'x')` → `'bad-mode'`; same-mode set keeps modeBy/turn.
  - free: `key` from both seats appends in call order (`key(r,0,'c'); key(r,1,'r')` → `'cr'`); Backspace from either removes last; sixth letter ignored; `key(r,0,'1')` → `'bad-input'`; `type` → `'free-mode'`; `pass`/`takeTurn` → `'free-mode'`.
  - free: `guess(r, 1, 'ignored', valid)` with `room.current = 'crane'` scores `'crane'`; with current `'cra'` → `'too-short'`.
  - turns: `key` out of turn → `'not-your-turn'`; holder's keys work.
  - any mode: `key` after game over → `'game-over'`.
- [ ] **Step 2:** `npm test --prefix server` → FAIL.
- [ ] **Step 3:** Implement in `server/room.js`.
- [ ] **Step 4:** `npm test --prefix server` → PASS; `npm test` → PASS.
- [ ] **Step 5:** Commit.

---

### Task 2: Server events

**Files:** Modify `server/app.js`; Test `server/test/app.test.js`.

**Interfaces:**
- Consumes Task 1.
- New events (ack `{ ok }` / `{ error }`, same `action()` helper): `key { k }` — broadcast only, no save (like `type`); `mode { mode }` — commit (broadcast + save).
- `guess` unchanged in wiring (room rules decide the word in free mode).

- [ ] **Step 1: Failing integration tests:** two clients; `mode {mode:'free'}` from seat 1 → both get `state.mode === 'free'`, `modeBy === 1`; `key` from both → a state with `current` containing both letters in order; seat 1 `guess` in free mode with server current `crane` → both get a state with one guess; `type` in free mode → `{ error: 'free-mode' }`; turns mode: seat 0 guesses → state `turn === 1` (auto-pass).
- [ ] **Step 2:** FAIL → **Step 3:** implement → **Step 4:** both suites PASS.
- [ ] **Step 5:** Commit.

---

### Task 3: Client plumbing and input

**Files:** Modify `public/js/collab.js`, `public/js/remote.js`, `public/js/app.js`; Test `test/collab.test.js`, `test/remote.test.js`.

**Interfaces:**
- `collab.js`: `key(k) -> Promise<ack>` (uses `request`, so it is acked and times out like other requests — not volatile); `setMode(mode) -> Promise<ack>`.
- `remote.js`: `planRemoteUpdate(local, view, mySeat)` — `local` gains `pendingKeys: number`. When `view.mode === 'free'`: keep local `current` only while `local.pendingKeys > 0 && !reset && reveal.length === 0`; otherwise take `view.current`. Turns-mode behaviour unchanged.
- `app.js`: remote state tracks `pendingKeys`. In free mode `remoteKey`: no turn check; a letter/Backspace edits locally (`editCurrent`) and calls `sender.key(k)` (increment `pendingKeys`, decrement when its ack resolves, then re-apply the latest view if one arrived meanwhile); Enter waits until `pendingKeys === 0`, then `sender.guess('')`, error copy as today. The "Wait for your turn" toast never shows in free mode.

- [ ] **Step 1: Failing tests:** `remote.test.js` — free mode takes `view.current` when `pendingKeys === 0` even if it's "my turn"; keeps local while `pendingKeys > 0`; takes view on reveal/reset regardless. `collab.test.js` — `key('c')` emits `key {k:'c'}` with an ack; `setMode('free')` emits `mode {mode:'free'}`.
- [ ] **Step 2:** FAIL → **Step 3:** implement → **Step 4:** `npm test` PASS.
- [ ] **Step 5:** Commit.

---

### Task 4: Mode switch UI, browser checks, docs

**Files:** Modify `public/js/collab-ui.js`, `public/index.html`, `public/styles.css`, `README.md`.

**Interfaces:** consumes `collab.setMode`, `view.mode`, `view.modeBy`.

- A two-option switch in the room bar ("Take turns" / "Free for all"), as two buttons with `aria-pressed`, matching existing `.btn` styling; current mode highlighted. Clicking the other option calls `collab.setMode(...)`; errors via the existing `say()` copy (add `'free-mode'` and `'bad-mode'` friendly copy).
- Banner in free mode: "Playing together" (lemon style); Pass/Take hidden.
- When a view's `mode` differs from the last one and `modeBy` isn't me: `toast('<name> switched to Free for all' | '… to Take turns')`.
- README "Play together" section: one short paragraph on the two modes.
- [ ] **Step 1:** Implement.
- [ ] **Step 2: Browser checks** (Playwright in the session scratchpad, site on port 5198 and server with `ALLOWED_ORIGINS=http://localhost:5198`; never touch port 5199): turns auto-pass after a guess (and not when the other is away); switch to free from seat 1 → both switch, seat 0 sees the toast; both type letters interleaved → both screens converge to the same row; Enter immediately after typing guesses the full word; switch back to turns → switcher has the turn; reconnect mid-free-mode keeps the mode; 375×667 screenshot of the bar in both modes (check nothing overlaps).
- [ ] **Step 3:** both suites PASS.
- [ ] **Step 4:** Commit.

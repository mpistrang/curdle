import { ANSWERS, VALID } from './words.js';
import {
  WORD_LENGTH, MAX_GUESSES, scoreGuess, keyStates, pickAnswer,
  emptyStats, recordResult, shareText,
} from './game.js';
import { planRemoteUpdate, holdKey, showFreeGuessError } from './remote.js';

// ---------- timing (ms), kept in step with styles.css ----------
const FLIP_STAGGER = 280;
const FLIP_DURATION = 460;
const REVEAL_TIME = FLIP_STAGGER * (WORD_LENGTH - 1) + FLIP_DURATION;
const RESULT_DELAY = { won: 1500, lost: 2600 }; // let the scene play out first

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const STATS_KEY = 'curdle-stats';
const HELP_KEY = 'curdle-seen-help';

// Mouth shape per number of misses: content, then worried, then aghast.
const MOUTHS = [
  'M93 229 Q100 235 107 229',
  'M94 230 Q100 233.5 106 230',
  'M94 231 Q100 231.5 106 231',
  'M94 232.5 Q100 228.5 106 232.5',
  'M93 232 Q96.5 229 100 232 Q103.5 235 107 232',
  'M97 231 a3 3.6 0 1 0 6 0 a3 3.6 0 1 0 -6 0',
];
const MOUTH_LOST = 'M91 233 q2.25 -3 4.5 0 t4.5 0 t4.5 0 t4.5 0';
const MOUTH_WON = 'M91 227 Q100 239 109 227 Z';

const $ = (id) => document.getElementById(id);
const boardEl = $('board');
const keyboardEl = $('keyboard');
const scene = $('scene');

let state;
let busy = false;       // true while a row is revealing
let dripTimer = null;
let resultTimer = null; // a result dialog still waiting for the scene to play out

// ---------- setup ----------

function newGame() {
  // A `?word=` URL parameter fixes the answer, which is handy for testing.
  const forced = new URLSearchParams(location.search).get('word')?.toLowerCase();
  state = {
    answer: forced && /^[a-z]{5}$/.test(forced) ? forced : pickAnswer(ANSWERS),
    guesses: [],
    scores: [],
    current: '',
    over: false,
    won: false,
  };
  resetBoard();
}

// Clears everything drawn for the previous game. Shared by solo and collab.
function resetBoard() {
  busy = false;
  clearTimeout(resultTimer); // an old game's result must not pop up over this one
  buildBoard();
  paintKeyboard();
  resetScene();
}

function buildBoard() {
  boardEl.innerHTML = '';
  for (let r = 0; r < MAX_GUESSES; r++) {
    const row = document.createElement('div');
    row.className = 'row';
    row.setAttribute('role', 'row');
    for (let c = 0; c < WORD_LENGTH; c++) {
      const tile = document.createElement('div');
      tile.className = 'tile';
      tile.setAttribute('role', 'gridcell');
      tile.style.setProperty('--i', c);
      row.append(tile);
    }
    boardEl.append(row);
  }
}

const KEY_ROWS = ['qwertyuiop', 'asdfghjkl', '+zxcvbnm-'];
const BACKSPACE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5h12v14H8l-6-7z"/><path d="M11 9l6 6M17 9l-6 6"/></svg>';

function buildKeyboard() {
  for (const letters of KEY_ROWS) {
    const row = document.createElement('div');
    row.className = 'kb-row';
    for (const ch of letters) {
      const key = document.createElement('button');
      key.className = 'key';
      key.type = 'button';
      if (ch === '+') {
        key.dataset.key = 'Enter';
        key.textContent = 'Enter';
        key.classList.add('wide');
      } else if (ch === '-') {
        key.dataset.key = 'Backspace';
        key.innerHTML = BACKSPACE_ICON;
        key.setAttribute('aria-label', 'Delete letter');
        key.classList.add('wide');
      } else {
        key.dataset.key = ch;
        key.textContent = ch;
      }
      row.append(key);
    }
    keyboardEl.append(row);
  }
  keyboardEl.addEventListener('click', (e) => {
    const key = e.target.closest('.key');
    if (!key) return;
    key.blur(); // so a later Enter on the physical keyboard doesn't re-click it
    handleKey(key.dataset.key);
  });
}

// ---------- input ----------

function handleKey(key) {
  if (busy) {
    // Solo drops keys mid-flip as always; in a room they're held and replayed
    // after the flip (see replayHeldKeys), since the bar already invites typing.
    if (remote) holdKey(remote.held, key);
    return;
  }
  if (remote) return remoteKey(key);
  if (state.over) {
    if (key === 'Enter') startOver();
    return;
  }
  if (key === 'Enter') return submit();
  editCurrent(key);
}

// Letter or Backspace on the row being typed. Returns true if it changed.
function editCurrent(key) {
  if (key === 'Backspace') {
    if (!state.current) return false;
    state.current = state.current.slice(0, -1);
    paintCurrentRow();
    return true;
  }
  if (/^[a-z]$/.test(key) && state.current.length < WORD_LENGTH) {
    state.current += key;
    paintCurrentRow(true);
    return true;
  }
  return false;
}

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (document.querySelector('dialog[open]')) return;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (key === 'Enter' || key === 'Backspace' || /^[a-z]$/.test(key)) {
    e.preventDefault();
    handleKey(key);
  }
});

function currentRowEl() {
  return boardEl.children[state.guesses.length];
}

function paintCurrentRow(popLast = false) {
  const tiles = currentRowEl().children;
  for (let i = 0; i < WORD_LENGTH; i++) {
    const ch = state.current[i] || '';
    tiles[i].textContent = ch;
    tiles[i].classList.toggle('filled', !!ch);
  }
  if (popLast) {
    const t = tiles[state.current.length - 1];
    t.style.animation = 'none';
    void t.offsetWidth; // restart the pop animation
    t.style.animation = '';
  }
}

async function submit({ instant = false } = {}) {
  const guess = state.current;
  if (guess.length < WORD_LENGTH) return reject('Not enough letters');
  if (!VALID.has(guess)) return reject('Not in the word list');

  const score = scoreGuess(guess, state.answer);
  const rowIndex = state.guesses.length;
  state.guesses.push(guess);
  state.scores.push(score);
  state.current = '';

  const won = guess === state.answer;
  const lost = !won && state.guesses.length === MAX_GUESSES;
  const game = state;
  busy = true;
  await revealRow(rowIndex, guess, score, { instant });
  if (state !== game) return; // a new game (or collab) started while this row flipped

  busy = false;
  paintKeyboard();
  const row = boardEl.children[rowIndex];
  if (won) return finish(true, row, instant);
  if (lost) return finish(false, row, instant);
  stepAfterGuess(guess, score);
}

// Flips one row to show its score. It also writes the letters, because a
// remote watcher may never have seen them typed. Resolves once the flip has
// played (on the next tick when instant or with reduced motion).
function revealRow(rowIndex, guess, score, { instant = false } = {}) {
  [...boardEl.children[rowIndex].children].forEach((tile, i) => {
    tile.textContent = guess[i];
    tile.classList.add('filled');
    tile.dataset.state = score[i];
    tile.setAttribute('aria-label', `${guess[i]}, ${describe(score[i])}`);
    if (!instant && !reducedMotion) tile.classList.add('flip');
  });
  return new Promise((resolve) => setTimeout(resolve, instant || reducedMotion ? 0 : REVEAL_TIME));
}

// A miss: lower the lemon and say what happened.
function stepAfterGuess(guess, score) {
  setStep(state.guesses.length);
  announce(`${guess}: ${score.map(describe).join(', ')}. The lemon drops lower. ${MAX_GUESSES - state.guesses.length} guesses left.`);
}

function describe(s) {
  return { correct: 'right spot', present: 'wrong spot', absent: 'not in word' }[s];
}

function reject(message) {
  toast(message);
  const row = currentRowEl();
  row.classList.remove('shake');
  void row.offsetWidth;
  row.classList.add('shake');
}

function paintKeyboard() {
  const states = keyStates(state.guesses, state.scores);
  keyboardEl.querySelectorAll('.key').forEach((k) => {
    const s = states[k.dataset.key];
    if (s) k.dataset.state = s;
    else delete k.dataset.state;
  });
}

// ---------- ending ----------

// `record: false` is for collab games, which don't count toward solo stats.
function finish(won, row, instant, { record = true } = {}) {
  state.over = true;
  state.won = won;
  if (record) saveStats(recordResult(loadStats(), won, state.guesses.length));

  if (won) {
    if (!reducedMotion && !instant) row.classList.add('bounce');
    sceneWon();
    announce(`Solved in ${state.guesses.length}. The lemon is flung away.`);
  } else {
    sceneCurdled();
    announce(`Out of guesses. The word was ${state.answer}. The milk has curdled.`);
  }
  resultTimer = setTimeout(() => showResult(), RESULT_DELAY[won ? 'won' : 'lost']);
}

function startOver() {
  $('result').close();
  newGame();
}

// ---------- collab (remote) ----------
// In a collab game the server owns the word and the guesses. This page only
// draws the views it sends and, on our turn, forwards keystrokes. The screens
// around it (room code, banner, buttons) live in collab-ui.js.

const GUESS_ERRORS = { 'too-short': 'Not enough letters', 'not-a-word': 'Not in the word list' };
const WAIT_TOAST_GAP = 2000;

// null in solo. In collab: the object built in enterRemote.
let remote = null;

/**
 * Switch input and drawing over to a server-owned game.
 * @param sender  { status, type(current), key(k) -> Promise<ack>,
 *                guess(word) -> Promise<ack>, newWord() }:
 *                the collab connection, or anything shaped like it. Keys only
 *                go through while `status` is 'connected'.
 * @param mySeat  () => this player's seat (it can change on a rejoin).
 */
export function enterRemote(sender, mySeat) {
  remote = {
    sender,
    mySeat,
    turn: null,       // turn from the last applied view
    pending: null,    // latest view that arrived mid-reveal
    guessing: false,  // a guess is on its way to the server
    waitToastAt: 0,
    synced: false,    // false until the first view is drawn
    latest: null,     // newest view received, applied or not (its `mode` rules input)
    pendingKeys: 0,   // free mode: keys sent and not yet acked
    keysSettled: [],  // free mode: resolvers waiting for pendingKeys to reach 0
    held: [],         // keys pressed mid-flip, replayed once it's drawn
    replaying: false, // replayHeldKeys is running: it sends one echo at the end
  };
  $('result').close();
  clearRemoteBoard();
}

/** Back to solo, with a fresh word. */
export function exitRemote() {
  remote = null;
  $('result').close();
  newGame();
}

function clearRemoteBoard() {
  // The answer stays unknown until the server reveals it at the end.
  state = { answer: null, guesses: [], scores: [], current: '', over: false, won: false };
  resetBoard();
}

/** Draw a server view. Safe to call with every `state` event. */
export function applyRemoteState(view) {
  if (!remote) return;
  remote.latest = view;
  // Mid-flip: keep only the newest view and draw it once the flip ends (Review Focus 2).
  if (busy) {
    remote.pending = view;
    return;
  }
  const plan = planRemoteUpdate(
    {
      guesses: state.guesses, scores: state.scores, over: state.over,
      turn: remote.turn, pendingKeys: remote.pendingKeys,
    },
    view,
    remote.mySeat(),
  );
  remote.turn = view.turn;
  // showResult puts the answer in innerHTML, so only ever accept five letters.
  if (/^[a-z]{5}$/.test(view.answer ?? '')) state.answer = view.answer;
  if (plan.reset) {
    $('result').close();
    clearRemoteBoard();
    remote.held = []; // typed for the old word
  }
  // Catching up on join or rejoin: show the board as it is, no slow replay.
  const instant = !remote.synced;
  remote.synced = true;
  if (plan.reveal.length) revealRemote(plan, view, instant);
  else settleRemote(plan, view, instant);
}

async function revealRemote(plan, view, instant) {
  const r = remote;
  const game = state;
  busy = true;
  state.current = ''; // the row being typed is about to become a guess
  for (const [i, { row, guess, score }] of plan.reveal.entries()) {
    state.guesses.push(guess);
    state.scores.push(score);
    await revealRow(row, guess, score, { instant });
    if (remote !== r || state !== game) return; // left, or a new word, mid-flip
    paintKeyboard();
    const last = i === plan.reveal.length - 1;
    if (!(last && plan.finish)) stepAfterGuess(guess, score);
  }
  busy = false;
  settleRemote(plan, view, instant);
}

function settleRemote(plan, view, instant) {
  if (plan.current !== null && !state.over) showRemoteCurrent(plan.current);
  if (plan.finish) {
    const row = boardEl.children[state.guesses.length - 1];
    finish(plan.finish.won, row, instant, { record: false });
  }
  if (remote.pending) {
    const next = remote.pending;
    remote.pending = null;
    applyRemoteState(next);
  }
  replayHeldKeys();
}

// Keys held mid-flip go through the normal path now that the newest view is
// drawn, so a key for someone else's turn still gets "Wait for your turn" and
// free-mode keys go to the server. Waits if that view started another flip.
function replayHeldKeys() {
  if (!remote || busy || remote.held.length === 0) return;
  const before = state.current;
  remote.replaying = true;
  for (const key of remote.held.splice(0)) remoteKey(key);
  remote.replaying = false;
  // Take turns echoes the row with volatile emits, and ones sent back to back
  // can be dropped, so the replayed letters go out as one.
  if (remote.latest?.mode !== 'free' && !remote.guessing && state.current !== before) {
    remote.sender.type(state.current);
  }
}

function showRemoteCurrent(current) {
  const grew = current.length > state.current.length;
  state.current = current;
  if (currentRowEl()) paintCurrentRow(grew);
}

function remoteKey(key) {
  // Not seated on a live connection: a letter would never reach the other
  // player. While paused, collab.js has already seen this key and is resuming.
  if (remote.sender.status !== 'connected') return;
  if (state.over || remote.guessing) return;
  if (remote.latest?.mode === 'free') return freeKey(key);
  if (remote.turn !== remote.mySeat()) {
    const now = Date.now();
    if (now - remote.waitToastAt >= WAIT_TOAST_GAP) {
      remote.waitToastAt = now;
      toast('Wait for your turn');
    }
    return;
  }
  if (key === 'Enter') return remoteGuess();
  if (editCurrent(key) && !remote.replaying) remote.sender.type(state.current);
}

async function remoteGuess() {
  const r = remote;
  r.guessing = true; // letters typed before the server answers would be lost
  const ack = await r.sender.guess(state.current);
  r.guessing = false;
  if (remote !== r || !ack?.error) return; // success: the state broadcast draws it
  if (!state.over) reject(GUESS_ERRORS[ack.error] ?? 'That guess didn’t go through. Try again.');
}

// ---------- free for all ----------
// Everyone edits the same row. Each key shows here at once and goes to the
// server, which combines everyone's keys in arrival order. While any of our
// keys are unanswered we keep our own letters (planRemoteUpdate); once the
// last one is acked we redraw from the newest view, which by then includes
// our keys and anyone else's, so every screen converges on the server's row.

function freeKey(key) {
  if (key === 'Enter') return freeGuess();
  if (!editCurrent(key)) return;
  const r = remote;
  r.pendingKeys++;
  r.sender.key(key).then(() => {
    // Success or error alike: this key is no longer in flight.
    r.pendingKeys--;
    if (r.pendingKeys > 0) return;
    for (const settle of r.keysSettled.splice(0)) settle();
    if (remote === r && r.latest) applyRemoteState(r.latest);
  });
}

// The server guesses its own row, so wait until it has all our keys first.
// If someone else's Enter got there first, ours fails on the emptied row; the
// guess count shows it, and that stale error stays quiet (showFreeGuessError).
async function freeGuess() {
  const r = remote;
  const guessesAtEnter = r.latest?.guesses.length ?? 0;
  r.guessing = true; // keys typed meanwhile wouldn't make it into this guess
  if (r.pendingKeys > 0) await new Promise((resolve) => r.keysSettled.push(resolve));
  const ack = remote === r ? await r.sender.guess('') : null;
  r.guessing = false;
  if (remote !== r || !showFreeGuessError(ack, guessesAtEnter, r.latest?.guesses.length ?? 0)) return;
  if (!state.over) reject(GUESS_ERRORS[ack.error] ?? 'That guess didn’t go through. Try again.');
}

// ---------- scene ----------

function setStep(step) {
  scene.dataset.step = step;
  scene.style.setProperty('--step', step);
  scene.style.setProperty('--bob', `${Math.max(0.9, 3.2 - step * 0.45)}s`);
  scene.style.setProperty('--slosh', `${Math.max(1.6, 4 - step * 0.45)}s`);
  $('mouth').setAttribute('d', MOUTHS[Math.min(step, MOUTHS.length - 1)]);
  startDrips(step);
}

function resetScene() {
  scene.classList.remove('won', 'curdled', 'splashing');
  setStep(0);
}

function sceneWon() {
  stopDrips();
  scene.classList.add('won');
  $('mouth').setAttribute('d', MOUTH_WON);
}

function sceneCurdled() {
  stopDrips();
  scene.dataset.step = MAX_GUESSES;
  scene.classList.add('curdled');
  setTimeout(() => {
    scene.classList.add('splashing');
    $('mouth').setAttribute('d', MOUTH_LOST);
  }, reducedMotion ? 0 : 520);
}

// Lemon juice starts to drip once the lemon gets close, faster each miss.
function startDrips(step) {
  stopDrips();
  if (reducedMotion || step < 3) return;
  const every = { 3: 2400, 4: 1300, 5: 650 }[step];
  const lemonY = 26 + step * 17;
  const fall = 172 - lemonY - 18; // from the lemon's underside to the milk surface
  dripTimer = setInterval(() => {
    const d = document.createElementNS('http://www.w3.org/2000/svg', 'ellipse');
    d.setAttribute('class', 'drip');
    d.setAttribute('cx', (Math.random() * 16 - 8).toFixed(1));
    d.setAttribute('cy', '18');
    d.setAttribute('rx', '1.6');
    d.setAttribute('ry', '2.2');
    $('drips').append(d);
    d.animate(
      [{ transform: 'translateY(0)', opacity: 1 }, { transform: `translateY(${fall}px)`, opacity: 0.9 }],
      { duration: 260 + fall * 9, easing: 'cubic-bezier(.5,0,1,1)' },
    ).onfinish = () => d.remove();
  }, every);
}

function stopDrips() {
  clearInterval(dripTimer);
  dripTimer = null;
  $('drips').replaceChildren();
}

// ---------- stats + dialogs ----------

function loadStats() {
  // Stored data is untrusted (hand-edited, or an older format): keep only
  // non-negative whole numbers, falling back to zero.
  const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  const s = emptyStats();
  try {
    const raw = JSON.parse(localStorage.getItem(STATS_KEY)) || {};
    for (const k of ['played', 'wins', 'streak', 'maxStreak']) s[k] = count(raw[k]);
    if (Array.isArray(raw.dist)) s.dist = s.dist.map((_, i) => count(raw.dist[i]));
  } catch { /* unreadable: start fresh */ }
  return s;
}

function saveStats(stats) {
  try { localStorage.setItem(STATS_KEY, JSON.stringify(stats)); } catch { /* private mode: play on */ }
}

function showResult() {
  const stats = loadStats();
  const over = state.over;
  $('result-title').textContent = !over ? 'Your stats' : state.won ? 'Still fresh' : 'Curdled';
  // Safe as HTML: state.answer is always five lowercase letters (see newGame
  // and applyRemoteState).
  $('result-word').innerHTML = !over ? '' : state.won
    ? `You got <strong>${state.answer}</strong> in ${state.guesses.length} ${state.guesses.length === 1 ? 'guess' : 'guesses'}.`
    : `The word was <strong>${state.answer}</strong>.`;
  $('result-word').hidden = !over;
  // A collab game doesn't count toward solo stats, so its result leaves them out.
  $('stats-block').hidden = !!remote && over;

  $('st-played').textContent = stats.played;
  $('st-win').textContent = stats.played ? Math.round((stats.wins / stats.played) * 100) : 0;
  $('st-streak').textContent = stats.streak;
  $('st-max').textContent = stats.maxStreak;

  const most = Math.max(1, ...stats.dist);
  // Built with DOM calls, not an HTML string: the counts come from localStorage,
  // and the Content-Security-Policy in render.yaml blocks inline style attributes.
  $('dist').replaceChildren(...stats.dist.map((n, i) => {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = i + 1;
    const bar = document.createElement('span');
    bar.className = 'bar';
    if (over && state.won && state.guesses.length === i + 1) bar.classList.add('this');
    bar.style.width = `${Math.max(8, (n / most) * 100)}%`;
    bar.textContent = n;
    li.append(label, bar);
    return li;
  }));

  $('share-btn').hidden = !over;
  $('again-btn').hidden = !over;
  $('close-form').hidden = over;
  $('result').showModal();
  if (over) $('again-btn').focus();
}

$('share-btn').addEventListener('click', async () => {
  const text = shareText(state.scores, state.won);
  try {
    await navigator.clipboard.writeText(text);
    toast('Result copied');
  } catch {
    toast('Copy failed. Your browser blocked the clipboard.');
  }
});
$('again-btn').addEventListener('click', () => {
  if (!remote) return startOver();
  // The server picks the word; its next view clears the board for both players.
  $('result').close();
  remote.sender.newWord();
});
$('help-btn').addEventListener('click', () => $('help').showModal());
$('stats-btn').addEventListener('click', showResult);
$('collab-btn').addEventListener('click', () => playTogether());

// ---------- play together (entry only; the screens are in collab-ui.js) ----------
// collab-ui.js and the socket library load only when wanted, so solo never
// depends on them. When they can't load, or there's no network, the offline
// message comes from index.html and needs nothing else (Review Focus 4).

const ROOM_CODE = /^[A-Za-z]{4}[2-9]?$/;

async function playTogether(code) {
  if (navigator.onLine === false) return $('collab-offline').showModal();
  let ui;
  try {
    ui = await import('./collab-ui.js');
  } catch {
    return $('collab-offline').showModal();
  }
  ui.openCollab({ code });
}

// Choosing solo from the offline message: drop ?room= so a reload doesn't ask
// again. Not while still in a room, which will rejoin once the network is back.
$('collab-offline').addEventListener('close', () => {
  if (!remote && new URLSearchParams(location.search).has('room')) history.replaceState(null, '', '/');
});

// Clicking the dimmed backdrop closes a dialog.
document.querySelectorAll('dialog').forEach((d) => {
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
});

// ---------- feedback ----------

export function toast(message) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  $('toasts').prepend(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 300);
  }, 1400);
}

function announce(message) {
  $('status').textContent = message;
}

// ---------- go ----------

buildKeyboard();
newGame();

// `?guesses=one,two` plays guesses instantly on load: a development aid for
// checking each scene state without typing.
const preset = new URLSearchParams(location.search).get('guesses');
const roomLink = new URLSearchParams(location.search).get('room');
if (preset) {
  for (const g of preset.toLowerCase().split(',').slice(0, MAX_GUESSES)) {
    if (state.over || state.guesses.includes(state.answer)) break;
    state.current = g;
    submit({ instant: true });
    busy = false;
  }
} else if (ROOM_CODE.test(roomLink ?? '')) {
  // Opened from a shared link: straight to joining, no help sheet in the way.
  playTogether(roomLink);
} else {
  if (roomLink !== null) history.replaceState(null, '', '/'); // not a code: ignore it
  try {
    if (!localStorage.getItem(HELP_KEY)) {
      $('help').showModal();
      localStorage.setItem(HELP_KEY, '1');
    }
  } catch { /* storage blocked: skip the first-visit help */ }
}

// Installable app: the service worker caches the game so it works offline.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => { /* still playable online */ });
}

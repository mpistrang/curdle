// Collab screens: the "Play together" sheet (name, start/join, waiting,
// errors, and the in-room menu: share, mode, rename, leave) and the in-room
// bar above the board (room code, tappable names, one banner). Loaded on
// demand by app.js, so
// solo play never needs this file or the socket library behind it.
// All names and codes are untrusted: they only ever go in via textContent.

import { connect } from './collab.js';
import { getName, setName } from './identity.js';
import { enterRemote, applyRemoteState, exitRemote, toast } from './app.js';

const $ = (id) => document.getElementById(id);
const sheet = $('collab');
const bar = $('collab-bar');

// Every code the server or collab.js can send, in words a grandparent can act on.
const MESSAGES = {
  'room-gone': 'That game has ended',
  'no-such-room': "We couldn't find that game. Check the code?",
  'bad-code': 'Room codes look like FROG. Check the code?',
  full: 'This game is full.',
  'bad-name': 'Please type a name first.',
  timeout: "The game server didn't answer. Try again?",
  // A request that timed out may still have seated our old connection.
  'already-in-room': 'That got stuck. Try again?',
  'slow-down': 'Whoa, too fast! Wait a moment and try again.',
  'not-your-turn': "It's not your turn.",
  'holder-is-here': "They're still here, so it's still their turn.",
  'no-one-to-pass-to': 'There is no one to pass to yet.',
  'choose-who': 'Tap a name to pass.',
  'bad-target': "They're not here right now. Pick someone else.",
  'free-mode': "Everyone's typing together now, so there are no turns.",
  'bad-mode': "That didn't switch. Try again?",
  'game-over': 'This game is over. Try a new word!',
};
const GENERIC = 'Something went wrong. Try again?';
const say = (code) => MESSAGES[code] ?? GENERIC;

let collab = null;   // live connection, or null
let connId = 0;      // bumps per connection so a dropped one's events are ignored
let status = null;   // last status from collab.js
let view = null;     // last view drawn in the bar
let playing = false; // app.js is in remote mode (between enterRemote and exitRemote)
let attempt = 0;     // bumps when the sheet is closed, cancelling a pending start/join
let afterName = null; // what Continue on the name step leads to
let statusWaiters = [];

// ---------- entry point ----------

/** Open the sheet; with `code` (from a ?room= link) go straight to joining. */
export async function openCollab({ code } = {}) {
  if (collab?.code) return showStep('room');
  const next = code ? () => join(code) : () => showStep('choose');
  if (!getName()) return askName(next);
  next();
}

// ---------- sheet steps ----------

function showStep(step) {
  for (const s of sheet.querySelectorAll('section[data-step]')) s.hidden = s.dataset.step !== step;
  if (step === 'choose') $('hello').textContent = `Hi, ${getName()}!`;
  if (step === 'room') {
    $('in-room-title').textContent = `You're in room ${collab.code}`;
    $('in-room-name').textContent = `Playing as ${getName()}`;
  }
  if (!sheet.open) sheet.showModal();
  sheet.querySelector(`section[data-step="${step}"] input, section[data-step="${step}"] .btn.primary`)?.focus();
}

function askName(next) {
  afterName = next;
  $('name-input').value = getName() ?? '';
  showStep('name');
}

function showError(code, { canJoin = true } = {}) {
  $('error-title').textContent = say(code);
  $('error-join-btn').hidden = !canJoin;
  showStep('error');
}

$('name-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('name-input').value.trim().replace(/\s+/g, ' ');
  if (!name) return;
  setName(name);
  if (collab?.code) {
    collab.rename(name).then((ack) => ack?.error && toast(say(ack.error)));
  }
  afterName?.();
});

$('start-btn').addEventListener('click', () => start());
$('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  // Accept a pasted link as well as a typed code; the server checks the format.
  const typed = $('code-input').value;
  const code = (/[?&]room=([^&#\s]+)/.exec(typed)?.[1] ?? typed).trim();
  if (code) join(code);
});
$('rename-btn').addEventListener('click', () => askName(() => showStep('choose')));
$('room-rename-btn').addEventListener('click', () => askName(() => showStep('room')));
$('error-start-btn').addEventListener('click', () => { forgetRoom(); start(); });
$('error-join-btn').addEventListener('click', () => { forgetRoom(); showStep('choose'); });
$('error-solo-btn').addEventListener('click', () => sheet.close());

// Closing the sheet any way (button, Esc, backdrop) while not in a room means
// "never mind": cancel what's pending and drop the connection.
sheet.addEventListener('close', () => {
  attempt++;
  if (collab?.code) return;
  forgetRoom();
  hangUp();
});

// ---------- connecting ----------

function ensureConnection() {
  if (collab) return;
  const id = ++connId;
  const mine = (fn) => (arg) => { if (id === connId) fn(arg); };
  collab = connect({ onState: mine(onState), onStatus: mine(onStatus), onError: mine(onError) });
}

function hangUp() {
  connId++;
  collab?.disconnect();
  collab = null;
  status = null;
  statusWaiters = [];
}

// Resolves true once connected, false if the browser went offline. Requests
// wait for this rather than queueing on the socket, whose 15 s ack timeout is
// shorter than a free server's cold start.
function whenConnected() {
  if (status === 'connected') return Promise.resolve(true);
  if (status === 'offline') return Promise.resolve(false);
  return new Promise((resolve) => statusWaiters.push(resolve));
}

async function enter(request) {
  const mine = ++attempt;
  try {
    await tryEnter(request, mine);
  } catch (err) {
    // Whatever threw (storage, crypto, a bad view), never leave a spinner.
    console.error(err);
    if (mine !== attempt) return;
    hangUp();
    showError(null);
  }
}

async function tryEnter(request, mine) {
  ensureConnection();
  showWait();
  const online = await whenConnected();
  if (mine !== attempt) return;
  if (!online) {
    hangUp();
    return goOffline();
  }
  const ack = await request(collab);
  if (mine !== attempt) {
    // The sheet was closed while we waited: don't leave a seat behind.
    if (ack?.ok) collab?.leave();
    return;
  }
  if (!ack?.ok) {
    // Still outside a room: hang up on every error. Only a seated player
    // pauses, so an open socket here would keep the free server awake for as
    // long as the sheet is forgotten; and a timed-out create/join may have
    // seated this socket anyway, which would refuse the next try
    // (already-in-room). The next attempt opens a fresh connection.
    hangUp();
    if (ack?.error === 'bad-name') return askName(() => enter(request));
    return showError(ack?.error);
  }
  enterRemote(collab, () => collab?.mySeat ?? null);
  playing = true;
  applyRemoteState(ack.view); // create doesn't broadcast, so this is the first view
  history.replaceState(null, '', `/?room=${ack.code}`);
  document.body.classList.add('in-room');
  bar.hidden = false;
  renderBar(ack.view);
  sheet.close();
}

const start = () => enter((c) => c.create(getName()));
const join = (code) => enter((c) => c.join(code, getName()));

const waiting = () => sheet.open && !sheet.querySelector('section[data-step="wait"]').hidden;

function showWait() {
  const waking = status === 'waking';
  $('wait-title').textContent = waking ? 'Waking up the game server…' : 'Connecting…';
  $('wait-note').hidden = !waking;
  if (!waiting()) showStep('wait');
}

function goOffline() {
  sheet.close();
  $('collab-offline').showModal();
}

// ---------- connection events ----------

function onStatus(next) {
  status = next;
  if (next === 'connected' || next === 'offline') {
    for (const resolve of statusWaiters) resolve(next === 'connected');
    statusWaiters = [];
  }
  if (next === 'waking' && waiting()) showWait();
  if (view && collab?.code) renderBar(view);
}

function onState(next) {
  // Views can arrive before our create/join ack; the ack's view covers those.
  if (!collab?.code) return;
  applyRemoteState(next);
  renderBar(next);
}

// A rejoin after a reconnect was refused or gave up: the room expired, someone
// took our seat, or the server stopped answering. Say so kindly and offer a way
// forward; never leave a stuck screen. Hang up too, so whatever they pick starts
// on a fresh socket the server holds nothing against. The board stays as it
// was until they pick; picking (or closing) calls forgetRoom.
function onError(code) {
  hangUp();
  hideBar();
  showError(code, { canJoin: code !== 'room-gone' });
}

function hideBar() {
  bar.hidden = true;
  document.body.classList.remove('in-room');
  view = null;
}

// Back to solo with a clean address bar. Safe to call when already solo.
function forgetRoom() {
  if (new URLSearchParams(location.search).has('room')) history.replaceState(null, '', '/');
  hideBar();
  if (playing) {
    playing = false;
    exitRemote();
  }
}

// ---------- in-room bar ----------

const MODE_NAMES = { turns: 'Take turns', free: 'Free for all' };

// The bar's height changes with the players (their names wrap onto a second
// line on a narrow phone) and the banner; styles.css sizes the tiles from it
// so the glass, board and keyboard still fit.
new ResizeObserver(() => {
  document.body.style.setProperty('--bar-h', `${bar.offsetHeight}px`);
}).observe(bar);

function renderBar(next) {
  // Notes only compare two views of the same room: the first after joining has
  // nothing to compare with (hideBar clears `view`), so it never toasts.
  if (view) announceChanges(view, next);
  view = next;
  const me = collab.mySeat;
  // An older server (mid-deploy) sends no mode; it only knows take-turns.
  const mode = view.mode ?? 'turns';
  const free = mode === 'free';
  const holder = view.turn === null ? null : view.seats[view.turn];
  const myTurn = view.turn !== null && view.turn === me;
  const live = status === 'connected';
  const others = view.seats.flatMap((seat, i) => (seat && i !== me ? [{ ...seat, i }] : []));
  const alone = others.length === 0;
  // Turns change hands by tapping names, not Pass/Take buttons: on my turn
  // another player's name passes to them (only if they're here); on anyone
  // else's turn my own name takes it. Never in Free for all or once it's over.
  const turns = live && !free && !view.over && !alone;
  const canPass = turns && myTurn && others.some((o) => o.connected);
  const canTake = turns && !myTurn;

  $('room-code').textContent = view.code;
  $('players').replaceChildren(...view.seats.flatMap((seat, i) => {
    if (!seat) return [];
    const mine = i === me;
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `player ${seat.connected ? 'here' : 'away'}`;
    btn.textContent = mine ? `${seat.name} (you)` : seat.name;
    let action = null;
    // Every label starts with or contains the visible name (WCAG label-in-name),
    // so voice control ("tap Gran") still finds it.
    if (mine && canTake) {
      action = () => collab.take();
      btn.setAttribute('aria-label', `${btn.textContent} — take the turn`);
    } else if (!mine && canPass && seat.connected) {
      action = () => collab.pass(i);
      btn.setAttribute('aria-label', `Pass to ${seat.name}`);
    } else {
      btn.setAttribute('aria-label', `${btn.textContent}, ${seat.connected ? 'here' : 'away'}`);
    }
    // A name that does nothing right now reads as plain text, out of the tab order.
    btn.disabled = !action;
    if (action) btn.addEventListener('click', () => act(action));
    li.append(btn);
    return [li];
  }));

  for (const [m, id] of [['turns', 'mode-turns-btn'], ['free', 'mode-free-btn']]) {
    const btn = $(id);
    btn.setAttribute('aria-pressed', String(mode === m));
    btn.disabled = !live;
  }

  let text;
  // Paused (hidden or idle a while): collab.js resumes on any key or tap.
  if (status === 'paused') text = 'Paused — tap to carry on';
  else if (!live) text = 'Reconnecting…';
  else if (alone) text = 'Waiting for someone to join…';
  else if (free) text = 'Playing together';
  else if (myTurn) text = 'Your turn!';
  else text = holder ? `${holder.name}'s turn` : '…';
  $('turn-text').textContent = text;

  // The how-to lives in a dismissible tip rather than the banner, so the
  // banner stays short once they've got it.
  const tip = canPass ? 'Tap a name to pass the turn.' : canTake ? 'Tap your name to take the turn back.' : null;
  $('name-tip-text').textContent = tip ?? '';
  $('name-tip').hidden = !tip || tipDismissed();
  $('turn-banner').classList.toggle('mine', live && (myTurn || free));
  $('share-banner-btn').hidden = !(live && alone);
}

// Notes for what changed between two consecutive views; never about me.
function announceChanges(prev, next) {
  const me = collab.mySeat;
  next.seats.forEach((seat, i) => {
    if (i === me) return;
    const was = prev.seats[i];
    if (seat && (!was || (was.name !== seat.name && !was.connected))) toast(`${seat.name} joined`);
    else if (was?.connected && !seat?.connected) toast(`${was.name} left`);
    else if (was && seat && !was.connected && seat.connected) toast(`${seat.name} is back`);
  });
  if (next.mode !== prev.mode && next.modeBy !== me) {
    const who = next.seats[next.modeBy]?.name ?? 'Someone';
    if (MODE_NAMES[next.mode]) toast(`${who} switched to ${MODE_NAMES[next.mode]}`);
  }
}

async function act(request) {
  const ack = await request();
  if (ack?.error) toast(say(ack.error));
}

// The menu's choices close it first: toasts (errors, "Link copied") sit under
// an open dialog, and one tap straight back to the glass suits small hands.
function switchMode(mode) {
  sheet.close();
  if (!view || (view.mode ?? 'turns') === mode) return;
  act(() => collab.setMode(mode));
}

$('mode-turns-btn').addEventListener('click', () => switchMode('turns'));
$('mode-free-btn').addEventListener('click', () => switchMode('free'));

$('leave-btn').addEventListener('click', () => {
  const c = collab;
  connId++; // its late events must not touch the solo board
  collab = null;
  status = null;
  forgetRoom();
  sheet.close(); // with no room left, its close handler just tidies up
  // Tell the server, then hang up; neither should hold up going back to solo.
  c?.leave().finally(() => c.disconnect());
});

// One dismissal hides both tips for good on this device. The flag in memory
// keeps it hidden for this visit even if storage is blocked (private mode).
const TIP_KEY = 'curdle-name-tip-dismissed';
let tipHidden = false;
function tipDismissed() {
  if (tipHidden) return true;
  try { tipHidden = localStorage.getItem(TIP_KEY) === '1'; } catch { /* storage blocked: show it */ }
  return tipHidden;
}
$('name-tip-close').addEventListener('click', () => {
  tipHidden = true;
  try { localStorage.setItem(TIP_KEY, '1'); } catch { /* private mode: hidden until reload */ }
  $('name-tip').hidden = true;
});

// From the banner while alone, or from the menu any time.
$('share-banner-btn').addEventListener('click', share);
$('share-room-btn').addEventListener('click', () => {
  sheet.close();
  share();
});

async function share() {
  const code = view?.code;
  if (!code) return;
  const url = `${location.origin}/?room=${code}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: 'Curdle', text: `Play Curdle with me! Room ${code}`, url });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return; // they closed the share sheet
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Link copied');
  } catch {
    toast(`Couldn't copy. The room code is ${code}`);
  }
}

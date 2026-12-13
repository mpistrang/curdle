// Connection to the collab server: status reporting, automatic re-join after
// reconnects, a keepalive so the free host doesn't sleep mid-game, and a pause
// so a forgotten tab doesn't keep it awake forever.
// No rendering here; screens consume the handlers.

import { io } from './vendor/socket.io.esm.min.js';
import { COLLAB_URL } from './config.js';
import { getPlayerId } from './identity.js';

const WAKING_AFTER_MS = 2000;
const KEEPALIVE_MS = 300000;
const ACK_TIMEOUT_MS = 15000; // an unanswered emit must not hang a promise forever
// Render counts inbound WebSocket traffic (Socket.IO pings every 10 s) as
// activity, so an open tab nobody looks at would burn the workspace's shared
// free hours. Hang up after this long hidden, or idle while visible (Ruling 13).
const HIDDEN_PAUSE_MS = 5 * 60 * 1000;
const IDLE_PAUSE_MS = 30 * 60 * 1000;
// Rejoins that fail while connected (no answer, server-error) give up after
// this many in a row rather than retrying every 3 s for the room's 7-day life.
const MAX_REJOIN_FAILURES = 5;

// `io` and `doc` are injectable so tests can pass a fake socket and document.
export function connect(
  { onState = () => {}, onStatus = () => {}, onError = () => {} } = {},
  { io: makeSocket = io, doc = globalThis.document } = {},
) {
  const socket = makeSocket(COLLAB_URL, {
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelayMax: 5000,
  });

  const collab = { mySeat: null, code: null };
  let lastName = null; // remembered only so a reconnect can re-join
  let everConnected = false;
  let waking = false;
  let status = null;
  let keepaliveTimer = null;
  let closed = false;
  let paused = false;
  // In a room, "connected" means the server has (re)seated this socket, so
  // keys typed between the socket coming back and the rejoin ack aren't lost.
  let seated = false;

  // ---------- status ----------
  // 'paused' is our own choice and wins; then 'offline' whenever the browser
  // says there's no network.
  function evaluate() {
    if (closed) return; // our own disconnect() isn't a "reconnecting" state
    let next;
    if (paused) next = 'paused';
    else if (navigator.onLine === false) next = 'offline';
    else if (socket.connected && (seated || !collab.code)) next = 'connected';
    else if (everConnected) next = 'reconnecting';
    else next = waking ? 'waking' : 'connecting';
    if (next !== status) {
      status = next;
      onStatus(next);
    }
  }

  // A cold free-tier server can take a while; tell the player it's waking.
  const wakingTimer = setTimeout(() => {
    waking = true;
    evaluate();
  }, WAKING_AFTER_MS);

  window.addEventListener('online', evaluate);
  window.addEventListener('offline', evaluate);

  // ---------- keepalive ----------
  function startKeepalive() {
    if (keepaliveTimer) return;
    keepaliveTimer = setInterval(() => {
      fetch(`${COLLAB_URL}/api/ping`, { mode: 'no-cors' }).catch(() => {});
    }, KEEPALIVE_MS);
  }

  function stopKeepalive() {
    clearInterval(keepaliveTimer);
    keepaliveTimer = null;
  }

  // ---------- requests ----------
  // Always resolves with the server's ack object; never rejects.
  function request(event, payload) {
    return new Promise((resolve) => {
      socket.timeout(ACK_TIMEOUT_MS).emit(event, payload, (err, ack) => {
        resolve(err ? { error: 'timeout' } : ack);
      });
    });
  }

  function enterRoom(ack, name) {
    if (!ack?.ok) return;
    collab.code = ack.code;
    collab.mySeat = ack.seat;
    lastName = name;
    seated = true;
    startKeepalive();
    armIdle();
    evaluate();
  }

  function clearRoom() {
    clearTimeout(retryTimer);
    collab.code = null;
    collab.mySeat = null;
    seated = false;
    rejoinFailures = 0;
    stopKeepalive();
  }

  // ---------- socket events ----------
  // Only these mean the server definitively refused us; anything else
  // (timeout, dropped mid-flight, slow-down, server-error) is worth retrying.
  const REJECTED = new Set(['no-such-room', 'full', 'bad-code', 'bad-name', 'bad-player']);
  const RETRY_MS = 3000;
  let rejoining = false;
  let retryTimer = null;
  let rejoinFailures = 0;

  async function rejoin() {
    if (rejoining) return; // a connect and a retry can overlap
    rejoining = true;
    const code = collab.code;
    const ack = await request('join', { code, playerId: getPlayerId(), name: lastName });
    rejoining = false;
    if (collab.code !== code) {
      // leave() ran while we were rejoining; undo the seat the server just gave us.
      if (ack?.ok) socket.emit('leave', {});
      return;
    }
    if (ack?.ok) {
      collab.mySeat = ack.seat;
      seated = true;
      rejoinFailures = 0;
      startKeepalive(); // stopped if we paused
      evaluate();
      onState(ack.view); // catch up on anything broadcast while we were away
      return;
    }
    if (!REJECTED.has(ack?.error)) {
      // A drop mid-rejoin isn't the server's answer: the next connect retries
      // and it doesn't count. Failing while connected does, up to a cap.
      if (socket.connected) rejoinFailures++;
      if (rejoinFailures < MAX_REJOIN_FAILURES) {
        // Keep the room: the next connect retries, or this timer if still connected.
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => {
          if (!closed && !paused && collab.code && socket.connected) rejoin();
        }, RETRY_MS);
        return;
      }
    }
    const error = REJECTED.has(ack?.error) ? ack.error : 'timeout';
    clearRoom();
    evaluate();
    // A vanished room is expected (expiry, lost Redis); the UI words it kindly.
    onError(error === 'no-such-room' ? 'room-gone' : error);
  }

  socket.on('connect', () => {
    everConnected = true;
    clearTimeout(wakingTimer);
    evaluate();
    if (collab.code) rejoin();
  });
  socket.on('disconnect', () => {
    seated = false;
    evaluate();
  });
  socket.on('connect_error', evaluate);
  socket.on('state', (view) => {
    armIdle(); // the other player is still playing: not idle
    onState(view);
  });

  // ---------- pausing ----------
  // Only a seated player pauses: the room (code + name) is kept, the socket
  // and keepalive stop, and the server marks us away as for any drop. Any
  // key, tap, or the tab showing again reconnects through the usual rejoin.
  let hiddenTimer = null;
  let idleTimer = null;

  function pause() {
    if (paused || closed || !collab.code) return;
    paused = true;
    clearTimeout(retryTimer);
    clearTimeout(idleTimer);
    stopKeepalive();
    socket.disconnect();
    evaluate();
  }

  function resume() {
    if (!paused || closed) return;
    paused = false;
    rejoinFailures = 0;
    armIdle();
    evaluate();
    socket.connect(); // its 'connect' handler rejoins the remembered room
  }

  // Idle only counts while visible; hidden has its own, shorter timer.
  function armIdle() {
    clearTimeout(idleTimer);
    if (paused || closed || doc?.visibilityState === 'hidden') return;
    idleTimer = setTimeout(pause, IDLE_PAUSE_MS);
  }

  function onActivity() {
    if (paused) resume();
    else armIdle();
  }

  function onVisibility() {
    clearTimeout(hiddenTimer);
    if (doc.visibilityState === 'hidden') {
      clearTimeout(idleTimer);
      hiddenTimer = setTimeout(pause, HIDDEN_PAUSE_MS);
    } else {
      onActivity();
    }
  }

  // Closing the tab or navigating away: hang up now, so the others see us
  // leave at once rather than after the server's check-in (~10-20 s). It's a
  // pause, not a leave: the room is kept, so a back/forward-cache restore
  // (pageshow with `persisted`) reconnects and rejoins like any resume.
  function onPageHide() {
    clearTimeout(hiddenTimer); // pausing now; the hidden timer would only re-pause later
    pause();
  }

  function onPageShow(event) {
    if (event.persisted) resume();
  }

  // Capture phase, so a key that resumes is seen here before app.js drops it.
  const ACTIVITY = ['keydown', 'pointerdown'];
  for (const type of ACTIVITY) doc?.addEventListener(type, onActivity, true);
  doc?.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);

  evaluate();

  // ---------- public API ----------
  // app.js reads this to drop keys that can't reach the server yet.
  Object.defineProperty(collab, 'status', { get: () => (closed ? 'closed' : status) });
  Object.assign(collab, {
    async create(name) {
      const ack = await request('create', { playerId: getPlayerId(), name });
      enterRoom(ack, name);
      return ack;
    },
    async join(code, name) {
      const ack = await request('join', { code, playerId: getPlayerId(), name });
      enterRoom(ack, name);
      return ack;
    },
    // Volatile: a keystroke typed while disconnected is stale by the time we're back.
    type(current) {
      socket.volatile.emit('type', { current });
    },
    // Free for all: one letter ('a'..'z') or 'Backspace'. Acked, not volatile:
    // app.js counts keys in flight and waits for them before Enter.
    key: (k) => request('key', { k }),
    // In free mode the server guesses its own row and ignores `word`.
    guess: (word) => request('guess', { word }),
    setMode: (mode) => request('mode', { mode }),
    // `to` is a seat; leave it out with two players (the server picks the other).
    pass: (to) => request('pass', { to }),
    take: () => request('take', {}),
    newWord: () => request('new-word', {}),
    async rename(name) {
      const ack = await request('rename', { name });
      if (ack?.ok) lastName = name;
      return ack;
    },
    // Forget the room first so a reconnect mid-leave can't re-join it.
    leave() {
      clearRoom();
      return request('leave', {});
    },
    disconnect() {
      closed = true;
      clearRoom();
      clearTimeout(wakingTimer);
      clearTimeout(hiddenTimer);
      clearTimeout(idleTimer);
      window.removeEventListener('online', evaluate);
      window.removeEventListener('offline', evaluate);
      for (const type of ACTIVITY) doc?.removeEventListener(type, onActivity, true);
      doc?.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      socket.disconnect();
    },
  });

  return collab;
}

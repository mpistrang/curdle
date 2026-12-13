// Connection to the collab server: status reporting, automatic re-join after
// reconnects, and a keepalive so the free host doesn't sleep mid-game.
// No rendering here; screens consume the handlers.

import { io } from './vendor/socket.io.esm.min.js';
import { COLLAB_URL } from './config.js';
import { getPlayerId } from './identity.js';

const WAKING_AFTER_MS = 2000;
const KEEPALIVE_MS = 300000;
const ACK_TIMEOUT_MS = 15000; // an unanswered emit must not hang a promise forever

// `io` is injectable so tests can pass a fake socket.
export function connect(
  { onState = () => {}, onStatus = () => {}, onError = () => {} } = {},
  { io: makeSocket = io } = {},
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

  // ---------- status ----------
  // 'offline' wins whenever the browser says there's no network.
  function evaluate() {
    if (closed) return; // our own disconnect() isn't a "reconnecting" state
    let next;
    if (navigator.onLine === false) next = 'offline';
    else if (socket.connected) next = 'connected';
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
    startKeepalive();
  }

  function clearRoom() {
    clearTimeout(retryTimer);
    collab.code = null;
    collab.mySeat = null;
    stopKeepalive();
  }

  // ---------- socket events ----------
  // Only these mean the server definitively refused us; anything else
  // (timeout, dropped mid-flight, slow-down, server-error) is worth retrying.
  const REJECTED = new Set(['no-such-room', 'full', 'bad-code', 'bad-name', 'bad-player']);
  const RETRY_MS = 3000;
  let rejoining = false;
  let retryTimer = null;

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
      onState(ack.view); // catch up on anything broadcast while we were away
      return;
    }
    if (!REJECTED.has(ack?.error)) {
      // Keep the room: the next connect retries, or this timer if still connected.
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        if (!closed && collab.code && socket.connected) rejoin();
      }, RETRY_MS);
      return;
    }
    clearRoom();
    // A vanished room is expected (expiry, lost Redis); the UI words it kindly.
    onError(ack.error === 'no-such-room' ? 'room-gone' : ack.error);
  }

  socket.on('connect', () => {
    everConnected = true;
    clearTimeout(wakingTimer);
    evaluate();
    if (collab.code) rejoin();
  });
  socket.on('disconnect', evaluate);
  socket.on('connect_error', evaluate);
  socket.on('state', (view) => onState(view));

  evaluate();

  // ---------- public API ----------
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
    guess: (word) => request('guess', { word }),
    pass: () => request('pass', {}),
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
      window.removeEventListener('online', evaluate);
      window.removeEventListener('offline', evaluate);
      socket.disconnect();
    },
  });

  return collab;
}

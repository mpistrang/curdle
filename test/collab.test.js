// collab.js against a fake socket: no server, no network, fake timers.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

// Browser globals collab.js (and config.js) touch.
const win = new EventTarget();
const nav = { onLine: true };
const pings = [];
globalThis.window = win;
globalThis.location = { hostname: 'localhost' };
Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true });
globalThis.fetch = async (url) => { pings.push(url); };
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };

const { connect } = await import('../public/js/collab.js');

const flush = () => new Promise((resolve) => setImmediate(resolve));

// Minimal Socket.IO stand-in. `reply(event, payload)` decides each ack;
// returning undefined simulates an ack that never arrives (timeout).
function fakeSocket(reply) {
  const listeners = {};
  const sent = [];
  const socket = {
    connected: false,
    sent,
    on(event, fn) { (listeners[event] ??= []).push(fn); },
    fire(event, ...args) { (listeners[event] ?? []).forEach((fn) => fn(...args)); },
    timeout() {
      return {
        emit(event, payload, cb) {
          sent.push({ event, payload });
          const res = reply(event, payload);
          if (res === undefined) cb(new Error('timeout'));
          else cb(null, res);
        },
      };
    },
    emit(event, payload) { sent.push({ event, payload }); },
    volatile: { emit(event, payload) { sent.push({ event, payload }); } },
    // Like Socket.IO: our own disconnect() still fires 'disconnect'.
    disconnect() { if (socket.connected) socket.down(); },
    connect() { socket.connects = (socket.connects ?? 0) + 1; socket.up(); },
    up() { socket.connected = true; socket.fire('connect'); },
    down() { socket.connected = false; socket.fire('disconnect'); },
  };
  return socket;
}

// Stand-in for `document`: visibility plus somewhere to fire input events.
function fakeDoc() {
  const doc = new EventTarget();
  doc.visibilityState = 'visible';
  doc.show = (state) => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  return doc;
}

function setup(reply, doc = fakeDoc()) {
  const socket = fakeSocket(reply);
  const log = { states: [], statuses: [], errors: [] };
  const collab = connect(
    { onState: (v) => log.states.push(v), onStatus: (s) => log.statuses.push(s), onError: (e) => log.errors.push(e) },
    { io: () => socket, doc },
  );
  return { socket, log, collab, doc };
}

const view = { seats: [{ name: 'Kid' }, null] };
const okAck = (extra = {}) => ({ ok: true, code: 'MINT', seat: 0, view, ...extra });

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  nav.onLine = true;
  pings.length = 0;
});
afterEach(() => mock.timers.reset());

test('create sets code and seat from the ack and starts the keepalive', async () => {
  const { socket, collab } = setup(() => okAck());
  socket.up();
  const ack = await collab.create('Kid');
  assert.equal(ack.ok, true);
  assert.equal(collab.code, 'MINT');
  assert.equal(collab.mySeat, 0);
  mock.timers.tick(300000);
  assert.equal(pings.length, 1);
  collab.disconnect();
});

test('an error ack leaves code unset and resolves instead of throwing', async () => {
  const { socket, collab } = setup(() => ({ error: 'bad-name' }));
  socket.up();
  assert.deepEqual(await collab.create(''), { error: 'bad-name' });
  assert.equal(collab.code, null);
  collab.disconnect();
});

test('join sets code from the ack (the server normalizes it)', async () => {
  const { socket, collab } = setup(() => okAck({ seat: 1 }));
  socket.up();
  await collab.join('mint', 'Grandma');
  assert.equal(collab.code, 'MINT');
  assert.equal(collab.mySeat, 1);
  collab.disconnect();
});

test('a request with no ack resolves { error: timeout }', async () => {
  const { socket, collab } = setup(() => undefined);
  socket.up();
  assert.deepEqual(await collab.guess('crane'), { error: 'timeout' });
  collab.disconnect();
});

test('reconnect re-joins with the remembered name and catches up on state', async () => {
  let seat = 0;
  const { socket, log, collab } = setup((event) => (event === 'join' || event === 'create' ? okAck({ seat }) : { ok: true }));
  socket.up();
  await collab.create('Kid');
  seat = 1;
  socket.sent.length = 0;
  socket.down();
  socket.up();
  await flush();
  const join = socket.sent.find((m) => m.event === 'join');
  assert.equal(join.payload.code, 'MINT');
  assert.equal(join.payload.name, 'Kid');
  assert.equal(collab.mySeat, 1);
  assert.deepEqual(log.states, [view]);
  collab.disconnect();
});

test('rejoin no-such-room reports room-gone, clears the room, stops the keepalive', async () => {
  let gone = false;
  const { socket, log, collab } = setup((event) => (gone && event === 'join' ? { error: 'no-such-room' } : okAck()));
  socket.up();
  await collab.create('Kid');
  gone = true;
  socket.down();
  socket.up();
  await flush();
  assert.deepEqual(log.errors, ['room-gone']);
  assert.equal(collab.code, null);
  assert.equal(collab.mySeat, null);
  mock.timers.tick(600000);
  assert.equal(pings.length, 0);
  collab.disconnect();
});

test('rejoin full clears the room and passes the code through', async () => {
  let full = false;
  const { socket, log, collab } = setup((event) => (full && event === 'join' ? { error: 'full' } : okAck()));
  socket.up();
  await collab.create('Kid');
  full = true;
  socket.down();
  socket.up();
  await flush();
  assert.deepEqual(log.errors, ['full']);
  assert.equal(collab.code, null);
  collab.disconnect();
});

test('rejoin timeout keeps the room and retries while connected', async () => {
  let flaky = false;
  const { socket, log, collab } = setup((event) => {
    if (event === 'join' && flaky) return undefined;
    return okAck();
  });
  socket.up();
  await collab.create('Kid');
  flaky = true;
  socket.down();
  socket.up();
  await flush();
  assert.equal(collab.code, 'MINT');
  assert.deepEqual(log.errors, []);
  flaky = false;
  socket.sent.length = 0;
  mock.timers.tick(3000);
  await flush();
  assert.equal(socket.sent.filter((m) => m.event === 'join').length, 1);
  assert.deepEqual(log.states, [view]);
  collab.disconnect();
});

test('rejoin that fails because the socket dropped keeps the room for the next connect', async () => {
  let drop = false;
  const { socket, log, collab } = setup((event) => {
    if (event === 'join' && drop) { socket.down(); return undefined; }
    return okAck();
  });
  socket.up();
  await collab.create('Kid');
  drop = true;
  socket.down();
  socket.up();
  await flush();
  assert.equal(collab.code, 'MINT');
  assert.deepEqual(log.errors, []);
  drop = false;
  socket.up();
  await flush();
  assert.deepEqual(log.states, [view]);
  collab.disconnect();
});

test('leave clears the code and stops the keepalive', async () => {
  const { socket, collab } = setup((event) => (event === 'leave' ? { ok: true } : okAck()));
  socket.up();
  await collab.create('Kid');
  await collab.leave();
  assert.equal(collab.code, null);
  assert.equal(collab.mySeat, null);
  mock.timers.tick(600000);
  assert.equal(pings.length, 0);
  collab.disconnect();
});

test('status: waking after 2 s, connected, reconnecting, and offline wins', async () => {
  const { socket, log, collab } = setup(() => okAck());
  assert.deepEqual(log.statuses, ['connecting']);
  mock.timers.tick(2000);
  assert.deepEqual(log.statuses, ['connecting', 'waking']);
  socket.up();
  assert.equal(log.statuses.at(-1), 'connected');
  socket.down();
  assert.equal(log.statuses.at(-1), 'reconnecting');
  nav.onLine = false;
  win.dispatchEvent(new Event('offline'));
  assert.equal(log.statuses.at(-1), 'offline');
  socket.up(); // socket is back but the browser says offline: offline keeps priority
  assert.equal(log.statuses.at(-1), 'offline');
  nav.onLine = true;
  win.dispatchEvent(new Event('online'));
  assert.equal(log.statuses.at(-1), 'connected');
  collab.disconnect();
});

test('rejoin gives up after 5 failures while connected: room cleared, error timeout', async () => {
  let flaky = false;
  const { socket, log, collab } = setup((event) => (event === 'join' && flaky ? undefined : okAck()));
  socket.up();
  await collab.create('Kid');
  flaky = true;
  socket.sent.length = 0;
  socket.down();
  socket.up();
  await flush();
  for (let i = 0; i < 4; i++) {
    assert.deepEqual(log.errors, []);
    mock.timers.tick(3000);
    await flush();
  }
  assert.equal(socket.sent.filter((m) => m.event === 'join').length, 5);
  assert.deepEqual(log.errors, ['timeout']);
  assert.equal(collab.code, null);
  // No endless loop: nothing more is sent, and the keepalive has stopped.
  mock.timers.tick(600000);
  await flush();
  assert.equal(socket.sent.filter((m) => m.event === 'join').length, 5);
  assert.equal(pings.length, 0);
  collab.disconnect();
});

test('a successful rejoin resets the failure count', async () => {
  let failures = 0;
  const { socket, log, collab } = setup((event) => {
    if (event === 'join' && failures > 0) { failures--; return undefined; }
    return okAck();
  });
  socket.up();
  await collab.create('Kid');
  for (let round = 0; round < 2; round++) {
    failures = 4;
    socket.down();
    socket.up();
    await flush();
    for (let i = 0; i < 4; i++) { mock.timers.tick(3000); await flush(); }
  }
  assert.deepEqual(log.errors, []);
  assert.equal(collab.code, 'MINT');
  assert.equal(log.states.length, 2);
  collab.disconnect();
});

test('status stays reconnecting until the rejoin is answered, so keys wait', async () => {
  let flaky = false;
  const { socket, log, collab } = setup((event) => (event === 'join' && flaky ? undefined : okAck()));
  socket.up();
  await collab.create('Kid');
  assert.equal(collab.status, 'connected');
  flaky = true;
  socket.down();
  socket.up();
  await flush();
  assert.equal(collab.status, 'reconnecting');
  flaky = false;
  mock.timers.tick(3000);
  await flush();
  assert.equal(collab.status, 'connected');
  assert.deepEqual(log.statuses.slice(-2), ['reconnecting', 'connected']);
  collab.disconnect();
});

test('pause after 5 minutes hidden; showing the tab again rejoins', async () => {
  const { socket, log, collab, doc } = setup(() => okAck());
  socket.up();
  await collab.create('Kid');
  doc.show('hidden');
  mock.timers.tick(299999);
  assert.equal(socket.connected, true);
  mock.timers.tick(1);
  assert.equal(socket.connected, false);
  assert.equal(log.statuses.at(-1), 'paused');
  assert.equal(collab.code, 'MINT'); // the room is kept for the rejoin
  pings.length = 0; // the keepalive's own 5-minute tick landed on the same instant
  mock.timers.tick(600000);
  assert.equal(pings.length, 0, 'keepalive stopped while paused');
  socket.sent.length = 0;
  doc.show('visible');
  await flush();
  assert.equal(socket.connects, 1);
  const join = socket.sent.find((m) => m.event === 'join');
  assert.deepEqual(join.payload, { code: 'MINT', playerId: join.payload.playerId, name: 'Kid' });
  assert.equal(log.statuses.at(-1), 'connected');
  mock.timers.tick(300000);
  assert.equal(pings.length, 1, 'keepalive back after resuming');
  collab.disconnect();
});

test('hidden for less than 5 minutes does not pause', async () => {
  const { socket, collab, doc } = setup(() => okAck());
  socket.up();
  await collab.create('Kid');
  doc.show('hidden');
  mock.timers.tick(200000);
  doc.show('visible');
  mock.timers.tick(200000);
  assert.equal(socket.connected, true);
  collab.disconnect();
});

test('pause after 30 idle minutes while visible; a key resumes', async () => {
  const { socket, log, collab, doc } = setup(() => okAck());
  socket.up();
  await collab.create('Kid');
  mock.timers.tick(20 * 60000);
  doc.dispatchEvent(new Event('pointerdown')); // local input restarts the clock
  mock.timers.tick(20 * 60000);
  socket.fire('state', view); // so does the other player moving
  mock.timers.tick(29 * 60000);
  assert.equal(socket.connected, true);
  mock.timers.tick(60000);
  assert.equal(socket.connected, false);
  assert.equal(log.statuses.at(-1), 'paused');
  doc.dispatchEvent(new Event('keydown'));
  await flush();
  assert.equal(socket.connected, true);
  assert.equal(log.statuses.at(-1), 'connected');
  assert.ok(socket.sent.some((m) => m.event === 'join'));
  collab.disconnect();
  assert.equal(collab.status, 'closed'); // a hung-up connection never reads as connected
});

test('no pause outside a room', async () => {
  const { socket, log, collab, doc } = setup(() => okAck());
  socket.up();
  doc.show('hidden');
  mock.timers.tick(60 * 60000);
  assert.equal(socket.connected, true);
  assert.ok(!log.statuses.includes('paused'));
  collab.disconnect();
});

test('key sends one letter with an ack and resolves the ack', async () => {
  const { socket, collab } = setup((event) => (event === 'key' ? { ok: true } : okAck()));
  socket.up();
  await collab.create('Kid');
  socket.sent.length = 0;
  assert.deepEqual(await collab.key('c'), { ok: true });
  assert.deepEqual(socket.sent, [{ event: 'key', payload: { k: 'c' } }]);
  collab.disconnect();
});

test('key without an answer resolves { error: timeout }', async () => {
  const { socket, collab } = setup((event) => (event === 'key' ? undefined : okAck()));
  socket.up();
  await collab.create('Kid');
  assert.deepEqual(await collab.key('Backspace'), { error: 'timeout' });
  collab.disconnect();
});

test('setMode sends mode, and pass sends the chosen seat', async () => {
  const { socket, collab } = setup((event) => (event === 'mode' || event === 'pass' ? { ok: true } : okAck()));
  socket.up();
  await collab.create('Kid');
  socket.sent.length = 0;
  assert.deepEqual(await collab.setMode('free'), { ok: true });
  await collab.pass(2);
  await collab.pass();
  assert.deepEqual(socket.sent, [
    { event: 'mode', payload: { mode: 'free' } },
    { event: 'pass', payload: { to: 2 } },
    { event: 'pass', payload: { to: undefined } },
  ]);
  collab.disconnect();
});

const restoreEvent = () => Object.assign(new Event('pageshow'), { persisted: true });

test('pagehide hangs up at once but keeps the room; a bfcache restore rejoins', async () => {
  const { socket, log, collab } = setup(() => okAck());
  socket.up();
  await collab.create('Kid');
  win.dispatchEvent(new Event('pagehide'));
  assert.equal(socket.connected, false);
  assert.equal(collab.code, 'MINT');
  pings.length = 0;
  mock.timers.tick(600000);
  assert.equal(pings.length, 0, 'keepalive stopped after pagehide');
  win.dispatchEvent(new Event('pageshow')); // not from the cache: nothing to do
  assert.equal(socket.connected, false);
  socket.sent.length = 0;
  win.dispatchEvent(restoreEvent());
  await flush();
  assert.equal(socket.connected, true);
  assert.ok(socket.sent.some((m) => m.event === 'join' && m.payload.code === 'MINT'));
  assert.equal(log.statuses.at(-1), 'connected');
  collab.disconnect();
});

test('pagehide cancels a pending hidden-pause timer', async () => {
  const { socket, collab, doc } = setup(() => okAck());
  socket.up();
  await collab.create('Kid');
  doc.show('hidden');
  win.dispatchEvent(new Event('pagehide'));
  win.dispatchEvent(restoreEvent());
  await flush();
  mock.timers.tick(5 * 60000); // the old hidden timer must not pause the restored page
  assert.equal(socket.connected, true);
  collab.disconnect();
});

test('disconnect removes the pagehide and pageshow listeners', async () => {
  const { socket, collab } = setup(() => okAck());
  socket.up();
  await collab.create('Kid');
  collab.disconnect();
  win.dispatchEvent(restoreEvent());
  await flush();
  assert.equal(socket.connected, false);
  assert.equal(socket.connects, undefined);
});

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
    disconnect() { socket.connected = false; },
    up() { socket.connected = true; socket.fire('connect'); },
    down() { socket.connected = false; socket.fire('disconnect'); },
  };
  return socket;
}

function setup(reply) {
  const socket = fakeSocket(reply);
  const log = { states: [], statuses: [], errors: [] };
  const collab = connect(
    { onState: (v) => log.states.push(v), onStatus: (s) => log.statuses.push(s), onError: (e) => log.errors.push(e) },
    { io: () => socket },
  );
  return { socket, log, collab };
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

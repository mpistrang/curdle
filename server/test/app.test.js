// Integration tests: real Socket.IO clients against a real server on port 0.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createCollabServer } from '../app.js';
import { createStore } from '../store.js';
import { createRoom } from '../room.js';

const silent = { warn() {}, error() {}, info() {}, log() {} };
const ORIGIN = 'http://test';

let store, app, url, clients;

beforeEach(async () => {
  store = createStore({ log: silent });
  app = createCollabServer({ store, allowedOrigins: [ORIGIN] });
  await new Promise((r) => app.httpServer.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${app.httpServer.address().port}`;
  clients = [];
});

afterEach(async () => {
  for (const c of clients) c.close();
  await app.close();
  await store.close();
});

async function client() {
  const sock = connect(url, { transports: ['websocket'], forceNew: true, extraHeaders: { origin: ORIGIN } });
  clients.push(sock);
  await withTimeout('the client to connect', (done, fail) => {
    sock.once('connect', done);
    sock.once('connect_error', fail);
  });
  return sock;
}

// Every wait below rejects after WAIT_MS: a missed ack or state must fail the
// test in seconds, not hang the run (node --test has no default timeout, and a
// hung test skips afterEach, leaving the server listening).
const WAIT_MS = 2000;
function withTimeout(label, start) {
  return new Promise((resolve, reject) => {
    let cleanup;
    const timer = setTimeout(() => {
      // `start` may return anything (socket.emit returns the socket), so only
      // call it when it is a function, or this throws before reject runs.
      if (typeof cleanup === 'function') cleanup();
      reject(new Error(`timed out waiting for ${label}`));
    }, WAIT_MS);
    const done = (value) => {
      clearTimeout(timer);
      resolve(value);
    };
    const fail = (err) => {
      clearTimeout(timer);
      reject(err);
    };
    cleanup = start(done, fail);
  });
}

const emit = (sock, event, payload) =>
  withTimeout(`ack of '${event}'`, (done) => {
    if (payload === undefined) sock.emit(event, done);
    else sock.emit(event, payload, done);
  });
const nextState = (sock) =>
  withTimeout('next state', (done) => {
    sock.once('state', done);
    return () => sock.off('state', done);
  });

// Start a two-player room; both clients are seated and have drained the join broadcast.
async function twoPlayers() {
  const a = await client();
  const created = await emit(a, 'create', { playerId: 'pa', name: 'Ann' });
  const b = await client();
  const sa = nextState(a);
  const joined = await emit(b, 'join', { code: created.code, playerId: 'pb', name: 'Bo' });
  await sa;
  return { a, b, code: created.code, created, joined };
}

test('create returns a code, seat 0 and a view with no answer', async () => {
  const a = await client();
  const res = await emit(a, 'create', { playerId: 'pa', name: 'Ann' });
  assert.equal(res.ok, true);
  assert.match(res.code, /^[A-Z]{4}[2-9]?$/);
  assert.equal(res.seat, 0);
  assert.equal(res.view.answer, null);
});

test('second client joins and both receive state with two seats', async () => {
  const a = await client();
  const { code } = await emit(a, 'create', { playerId: 'pa', name: 'Ann' });
  const b = await client();
  const sa = nextState(a);
  const sb = nextState(b);
  const res = await emit(b, 'join', { code: code.toLowerCase(), playerId: 'pb', name: 'Bo' });
  assert.equal(res.seat, 1);
  // Clients rely on the normalized code in the ack (typed lowercase above).
  assert.equal(res.code, code);
  for (const s of [await sa, await sb]) assert.equal(s.seats.filter(Boolean).length, 2);
});

test('type reaches the other seat; the non-turn seat gets not-your-turn', async () => {
  const { a, b } = await twoPlayers();
  const sb = nextState(b);
  assert.deepEqual(await emit(a, 'type', { current: 'cr' }), { ok: true });
  assert.equal((await sb).current, 'cr');
  assert.deepEqual(await emit(b, 'type', { current: 'cr' }), { error: 'not-your-turn' });
});

test('valid guess broadcasts one guess and keeps the answer hidden', async () => {
  // Known answer, so the guess can't accidentally win.
  await store.save(createRoom('FROG', 'plumb', Date.now()));
  const a = await client();
  await emit(a, 'join', { code: 'FROG', playerId: 'pa', name: 'Ann' });
  const b = await client();
  await emit(b, 'join', { code: 'FROG', playerId: 'pb', name: 'Bo' });
  const sa = nextState(a);
  const sb = nextState(b);
  assert.deepEqual(await emit(a, 'guess', { word: 'crane' }), { ok: true });
  for (const s of [await sa, await sb]) {
    assert.equal(s.guesses.length, 1);
    assert.equal(s.answer, null);
  }
});

test('third client gets full; unknown room and bad code are rejected', async () => {
  const { code } = await twoPlayers();
  // Rooms hold four players now, so fill the other two seats before the fifth.
  for (const [id, name] of [['p3', 'Di'], ['p4', 'Ed']]) {
    assert.ok((await emit(await client(), 'join', { code, playerId: id, name })).view);
  }
  const c = await client();
  assert.deepEqual(await emit(c, 'join', { code, playerId: 'pc', name: 'Cy' }), { error: 'full' });
  // ZZZZ: a valid code that pickCode never generates (a CODE_WORDS entry would
  // occasionally be the room just created).
  assert.deepEqual(await emit(c, 'join', { code: 'ZZZZ', playerId: 'pc', name: 'Cy' }), { error: 'no-such-room' });
  assert.deepEqual(await emit(c, 'join', { code: 'fr0g', playerId: 'pc', name: 'Cy' }), { error: 'bad-code' });
  assert.deepEqual(await emit(c, 'join', { code, playerId: 'pc', name: '   ' }), { error: 'bad-name' });
});

test('reconnect: disconnect marks seat offline; same playerId gets the seat back', async () => {
  const { a, b, code } = await twoPlayers();
  const sb = nextState(b);
  a.close();
  assert.equal((await sb).seats[0].connected, false);
  const a2 = await client();
  const res = await emit(a2, 'join', { code, playerId: 'pa', name: 'Ann' });
  assert.equal(res.seat, 0);
  assert.equal(res.view.turn, 0);
});

test('joining the same room again on the same socket answers ok with the same seat', async () => {
  const a = await client();
  const created = await emit(a, 'create', { playerId: 'pa', name: 'Ann' });
  // A client whose first ack timed out retries on the same socket.
  const again = await emit(a, 'join', { code: created.code, playerId: 'pa', name: 'Ann' });
  assert.equal(again.ok, true);
  assert.equal(again.code, created.code);
  assert.equal(again.seat, created.seat);
  assert.equal(again.view.seats.filter(Boolean).length, 1);
  // Still refused: another room, or creating a second one.
  assert.deepEqual(await emit(a, 'join', { code: 'ZZZZ', playerId: 'pa', name: 'Ann' }), { error: 'already-in-room' });
  assert.deepEqual(await emit(a, 'create', { playerId: 'pa', name: 'Ann' }), { error: 'already-in-room' });
});

test('a room loaded from the store starts with every seat away', async () => {
  // As if the server crashed mid-game: both seats were saved as connected.
  const room = createRoom('MILK', 'plumb', Date.now());
  room.seats = [{ playerId: 'pa', name: 'Ann', connected: true }, { playerId: 'pb', name: 'Bo', connected: true }];
  room.turn = 1;
  await store.save(room);
  const a = await client();
  const res = await emit(a, 'join', { code: 'MILK', playerId: 'pa', name: 'Ann' });
  assert.equal(res.seat, 0);
  assert.equal(res.view.seats[0].connected, true);
  assert.equal(res.view.seats[1].connected, false);
  // So Ann can take Bo's turn rather than wait on a ghost.
  assert.deepEqual(await emit(a, 'take'), { ok: true });
});

test('a store failure while loading a room answers server-error, not no-such-room', async () => {
  store.get = async () => { throw new Error('redis down'); };
  const a = await client();
  assert.deepEqual(await emit(a, 'join', { code: 'MILK', playerId: 'pa', name: 'Ann' }), { error: 'server-error' });
});

test('pass moves the turn', async () => {
  const { a, b } = await twoPlayers();
  const sb = nextState(b);
  assert.deepEqual(await emit(a, 'pass'), { ok: true });
  assert.equal((await sb).turn, 1);
});

test('leave frees the seat and broadcasts', async () => {
  const { a, b } = await twoPlayers();
  const sb = nextState(b);
  assert.deepEqual(await emit(a, 'leave'), { ok: true });
  const s = await sb;
  assert.equal(s.seats[0], null);
  assert.equal(s.turn, 1);
  assert.deepEqual(await emit(a, 'pass'), { error: 'not-in-room' });
});

test('rename cleans the name and rejects empty ones', async () => {
  const { a, b } = await twoPlayers();
  assert.deepEqual(await emit(a, 'rename', { name: '  ' }), { error: 'bad-name' });
  const sb = nextState(b);
  assert.deepEqual(await emit(a, 'rename', { name: '  Annie   B ' }), { ok: true });
  assert.equal((await sb).seats[0].name, 'Annie B');
});

test('events before joining ack not-in-room', async () => {
  const c = await client();
  assert.deepEqual(await emit(c, 'guess', { word: 'crane' }), { error: 'not-in-room' });
  assert.deepEqual(await emit(c, 'take'), { error: 'not-in-room' });
});

test('malformed payloads and missing acks never crash the server', async () => {
  const c = await client();
  assert.equal((await emit(c, 'create', 'oops')).error, 'bad-name');
  assert.equal((await emit(c, 'join', null)).error, 'bad-code');
  c.emit('create');
  c.emit('join', 42);
  c.emit('guess', { word: 1 });
  const res = await emit(c, 'create', { playerId: 'p', name: 'Zed' });
  // The earlier ack-less `create` may have already seated this socket.
  assert.ok(res.ok || res.error === 'already-in-room');
  assert.deepEqual(await emit(c, 'guess', 'x'), { error: 'too-short' });
  c.emit('guess', { word: 'crane' }); // no ack
  assert.equal((await emit(c, 'rename', { name: 'Z' })).ok, true);
});

test('two simultaneous joins on an unloaded room share one Room object', async () => {
  await store.save(createRoom('MILK', 'plumb', Date.now()));
  const a = await client();
  const b = await client();
  const [ra, rb] = await Promise.all([
    emit(a, 'join', { code: 'MILK', playerId: 'pa', name: 'Ann' }),
    emit(b, 'join', { code: 'MILK', playerId: 'pb', name: 'Bo' }),
  ]);
  assert.deepEqual([ra.seat, rb.seat].sort(), [0, 1]);
});

test('rate limit: bursts beyond 40 events get slow-down', async () => {
  const c = await client();
  const results = await Promise.all(Array.from({ length: 60 }, () => emit(c, 'pass')));
  assert.ok(results.some((r) => r.error === 'slow-down'));
});

test('take lets the remaining player carry on when the holder is offline', async () => {
  const { a, b } = await twoPlayers();
  const sb = nextState(b);
  a.close();
  await sb;
  const s2 = nextState(b);
  assert.deepEqual(await emit(b, 'take'), { ok: true });
  assert.equal((await s2).turn, 1);
});

test('new-word is refused mid-game', async () => {
  const { a } = await twoPlayers();
  assert.deepEqual(await emit(a, 'new-word'), { error: 'not-over' });
});

test('origin check: a client with a disallowed Origin header cannot connect', async () => {
  const evil = connect(url, { transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders: { origin: 'http://evil' } });
  clients.push(evil);
  const err = await withTimeout('the refused connection to report', (done) => {
    evil.once('connect_error', done);
    evil.once('connect', () => done(null));
  });
  assert.ok(err, 'expected connect_error');
});

test('GET /api/ping answers pong with CORS for allowed origins only', async () => {
  const ok = await fetch(`${url}/api/ping`, { headers: { origin: ORIGIN } });
  assert.equal(await ok.text(), 'pong');
  assert.equal(ok.headers.get('access-control-allow-origin'), ORIGIN);
  const other = await fetch(`${url}/api/ping`, { headers: { origin: 'http://evil' } });
  assert.equal(await other.text(), 'pong');
  assert.equal(other.headers.get('access-control-allow-origin'), null);
});

// Second-tab scenario: pa has two sockets, one leaves, pc takes the seat.
async function staleSeatSetup() {
  const s1 = await client();
  const { code } = await emit(s1, 'create', { playerId: 'pa', name: 'Ann' });
  const b = await client();
  await emit(b, 'join', { code, playerId: 'pb', name: 'Bo' });
  const s2 = await client();
  assert.equal((await emit(s2, 'join', { code, playerId: 'pa', name: 'Ann' })).seat, 0);
  assert.deepEqual(await emit(s1, 'leave'), { ok: true });
  const c = await client();
  assert.equal((await emit(c, 'join', { code, playerId: 'pc', name: 'Cy' })).seat, 0);
  return { s2, c, code };
}

test('stale socket cannot act for a seat another player now holds', async () => {
  const { s2 } = await staleSeatSetup();
  assert.deepEqual(await emit(s2, 'guess', { word: 'crane' }), { error: 'not-in-room' });
  assert.deepEqual(await emit(s2, 'rename', { name: 'Eve' }), { error: 'not-in-room' });
});

test('stale socket disconnecting leaves the new seat holder connected', async () => {
  const { s2, code } = await staleSeatSetup();
  s2.close();
  await new Promise((r) => setTimeout(r, 50));
  // Four seats now: fill the two empty ones, then a fifth is refused only if
  // the new seat holder (Cy, seat 0) is still connected.
  for (const [id, name] of [['p3', 'Di'], ['p4', 'Ed']]) {
    assert.ok((await emit(await client(), 'join', { code, playerId: id, name })).view);
  }
  const d = await client();
  assert.deepEqual(await emit(d, 'join', { code, playerId: 'pd', name: 'Fay' }), { error: 'full' });
});

test('a socket that drops while join is loading the room does not become a ghost seat', async () => {
  await store.save(createRoom('MILK', 'plumb', Date.now()));
  let release;
  const gate = new Promise((r) => (release = r));
  const realGet = store.get;
  let entered;
  const inLoad = withTimeout('the server to start loading the room', (done) => {
    entered = done;
  });
  store.get = async (code) => {
    entered();
    await gate;
    return realGet(code);
  };
  const a = await client();
  a.emit('join', { code: 'MILK', playerId: 'pa', name: 'Ann' }, () => {});
  await inLoad; // make sure the server is mid-await before the drop
  a.close();
  const deadline = Date.now() + WAIT_MS;
  while (app.io.sockets.sockets.size > 0) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the server to drop the closed socket');
    await new Promise((r) => setTimeout(r, 5));
  }
  release();
  await new Promise((r) => setTimeout(r, 50));
  const b = await client();
  const res = await emit(b, 'join', { code: 'MILK', playerId: 'pb', name: 'Bo' });
  assert.equal(res.seat, 0);
  assert.deepEqual(res.view.seats.map((s) => s && s.name), ['Bo', null, null, null]);
});

// --- collab play modes: four seats, auto-pass, choose-who, free for all ---

// Resolves with the first state (from now on) that satisfies `pred`.
const stateWhere = (sock, pred) =>
  withTimeout('a matching state', (done) => {
    const on = (s) => {
      if (pred(s)) {
        sock.off('state', on);
        done(s);
      }
    };
    sock.on('state', on);
    return () => sock.off('state', on);
  });

// n clients seated in one fresh room (seat i has playerId `p${i}`).
async function seated(n) {
  const first = await client();
  const { code } = await emit(first, 'create', { playerId: 'p0', name: 'P0' });
  const socks = [first];
  for (let i = 1; i < n; i++) {
    const s = await client();
    assert.ok((await emit(s, 'join', { code, playerId: `p${i}`, name: `P${i}` })).ok);
    socks.push(s);
  }
  return { socks, code };
}

test('four clients fill a room; a fifth gets full', async () => {
  const { code } = await seated(4);
  assert.deepEqual(await emit(await client(), 'join', { code, playerId: 'p9', name: 'Zed' }), { error: 'full' });
});

test('turns mode with two players: a guess auto-passes the turn', async () => {
  const { socks: [a, b] } = await seated(2);
  const next = stateWhere(b, (s) => s.guesses.length === 1);
  assert.deepEqual(await emit(a, 'guess', { word: 'crane' }), { ok: true });
  assert.equal((await next).turn, 1);
});

test('turns mode with three players: a guess keeps the turn, pass {to} moves it', async () => {
  const { socks: [a, b, c] } = await seated(3);
  const guessed = stateWhere(b, (s) => s.guesses.length === 1);
  assert.deepEqual(await emit(a, 'guess', { word: 'crane' }), { ok: true });
  assert.equal((await guessed).turn, 0);
  assert.deepEqual(await emit(a, 'pass'), { error: 'choose-who' });
  const passed = stateWhere(c, (s) => s.turn === 2);
  assert.deepEqual(await emit(a, 'pass', { to: 2 }), { ok: true });
  assert.equal((await passed).turn, 2);
  assert.deepEqual(await emit(c, 'pass', { to: 'x' }), { error: 'bad-target' });
});

test('mode: seat 1 switches to free and everyone sees mode and modeBy', async () => {
  const { socks: [a, b] } = await seated(2);
  const seen = stateWhere(a, (s) => s.mode === 'free');
  assert.deepEqual(await emit(b, 'mode', { mode: 'free' }), { ok: true });
  assert.equal((await seen).modeBy, 1);
  assert.deepEqual(await emit(a, 'mode', { mode: 'bogus' }), { error: 'bad-mode' });
});

test('free mode: keys from both build one row, guess submits it, type is refused', async () => {
  const { socks: [a, b] } = await seated(2);
  assert.ok((await emit(a, 'mode', { mode: 'free' })).ok);
  assert.deepEqual(await emit(a, 'type', { current: 'cr' }), { error: 'free-mode' });
  const both = stateWhere(a, (s) => s.current === 'cr');
  assert.deepEqual(await emit(a, 'key', { k: 'c' }), { ok: true });
  assert.deepEqual(await emit(b, 'key', { k: 'r' }), { ok: true });
  assert.equal((await both).current, 'cr');
  for (const k of 'ane') await emit(b, 'key', { k });
  const guessed = stateWhere(a, (s) => s.guesses.length === 1);
  assert.deepEqual(await emit(b, 'guess', {}), { ok: true });
  assert.equal((await guessed).current, '');
});

test('key with a malformed payload answers an error and never crashes', async () => {
  const { socks: [a] } = await seated(2);
  assert.ok((await emit(a, 'key', { k: 5 })).error);
  assert.ok((await emit(a, 'key')).error);
});

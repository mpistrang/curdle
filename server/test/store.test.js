import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../store.js';
import { createRoom } from '../room.js';

// A silent logger keeps the "REDIS_URL not set" warning out of test output.
const quiet = { warn() {}, error() {} };

test('save then get returns an equal room', async () => {
  const store = createStore({ log: quiet });
  const room = createRoom('ABCD', 'crane', 1000);
  await store.save(room);
  assert.deepEqual(await store.get('ABCD'), room);
});

test('exists is true after save and false for unknown code', async () => {
  const store = createStore({ log: quiet });
  await store.save(createRoom('ABCD', 'crane', 1000));
  assert.equal(await store.exists('ABCD'), true);
  assert.equal(await store.exists('ZZZZ'), false);
});

test('get of unknown code returns null', async () => {
  const store = createStore({ log: quiet });
  assert.equal(await store.get('NOPE'), null);
});

test('stored copy is independent of the original', async () => {
  const store = createStore({ log: quiet });
  const room = createRoom('ABCD', 'crane', 1000);
  await store.save(room);
  room.guesses.push('slate');
  assert.deepEqual((await store.get('ABCD')).guesses, []);
});

// Port 1 has nothing listening, so every Redis command fails.
test('unreachable Redis: get rejects (not "no such room"); save and exists still swallow', async () => {
  const store = createStore({ redisUrl: 'redis://127.0.0.1:1', log: quiet });
  try {
    await assert.rejects(store.get('ABCD'));
    await store.save(createRoom('ABCD', 'crane', 1000));
    assert.equal(await store.exists('ABCD'), false);
  } finally {
    await store.close();
  }
});

test('warns once when REDIS_URL is not set', () => {
  const warnings = [];
  createStore({ log: { warn: (m) => warnings.push(m), error() {} } });
  assert.deepEqual(warnings, ['REDIS_URL not set: rooms are kept in memory only']);
});

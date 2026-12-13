// identity.js: the player id must still be minted where crypto.randomUUID
// is missing (plain-http pages on the LAN aren't a secure context).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };

const { getPlayerId } = await import('../public/js/identity.js');

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test('without crypto.randomUUID, the id is a v4 UUID built from getRandomValues', () => {
  Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
  try {
    const id = getPlayerId();
    assert.match(id, UUID_V4);
    assert.equal(getPlayerId(), id); // stored, so it stays the same player
  } finally {
    delete crypto.randomUUID; // back to the prototype's real one
  }
});

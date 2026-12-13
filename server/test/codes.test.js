import test from 'node:test';
import assert from 'node:assert/strict';
import { CODE_WORDS, normalizeCode, pickCode } from '../codes.js';

test('normalizeCode uppercases, trims, and accepts an optional digit 2-9', () => {
  assert.equal(normalizeCode(' frog '), 'FROG');
  assert.equal(normalizeCode('frog7'), 'FROG7');
});

test('normalizeCode rejects bad input', () => {
  assert.equal(normalizeCode('FR0G'), null);
  assert.equal(normalizeCode('frog1'), null);
  assert.equal(normalizeCode('frogs7x'), null);
  assert.equal(normalizeCode(null), null);
  assert.equal(normalizeCode(42), null);
});

test('CODE_WORDS are 50-80 unique four-letter uppercase words', () => {
  assert.ok(CODE_WORDS.length >= 50 && CODE_WORDS.length <= 80);
  for (const w of CODE_WORDS) assert.match(w, /^[A-Z]{4}$/);
  assert.equal(new Set(CODE_WORDS).size, CODE_WORDS.length);
});

test('pickCode returns a plain word when it is free', async () => {
  assert.ok(CODE_WORDS.includes(await pickCode(async () => false)));
});

test('pickCode appends a digit when every plain word is taken', async () => {
  const code = await pickCode(async (c) => c.length === 4);
  assert.match(code, /^[A-Z]{4}[2-9]$/);
});

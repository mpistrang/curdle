import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreGuess, keyStates, recordResult, emptyStats, shareText, pickAnswer } from '../public/js/game.js';
import { ANSWERS, VALID } from '../public/js/words.js';

const S = (str) => [...str].map((c) => ({ c: 'correct', p: 'present', a: 'absent' })[c]);

test('exact match is all correct', () => {
  assert.deepEqual(scoreGuess('lemon', 'lemon'), S('ccccc'));
});

test('no shared letters is all absent', () => {
  assert.deepEqual(scoreGuess('quick', 'lemon'), S('aaaaa'));
});

test('misplaced letters are present', () => {
  assert.deepEqual(scoreGuess('melon', 'lemon'), S('pcpcc'));
});

test('repeated guess letter only scores as many times as the answer has it', () => {
  // answer has one 'l'
  assert.deepEqual(scoreGuess('llama', 'lemon'), S('caapa'));
  assert.deepEqual(scoreGuess('hello', 'lemon'), S('acpap'));
});

test('exact matches claim a letter before misplaced ones', () => {
  // answer 'cream' has one 'e' at index 2; guess 'geese' has e at 1,2,4
  assert.deepEqual(scoreGuess('geese', 'cream'), S('aacaa'));
});

test('repeated answer letters can both pay out', () => {
  assert.deepEqual(scoreGuess('eerie', 'sheep'), S('ppaaa'));
});

test('keyboard keeps the best state per letter', () => {
  const guesses = ['melon', 'lemon'];
  const scores = guesses.map((g) => scoreGuess(g, 'lemon'));
  const k = keyStates(guesses, scores);
  assert.equal(k.m, 'correct');
  assert.equal(k.l, 'correct');
});

test('stats: wins extend streak and fill distribution, losses reset streak', () => {
  let s = emptyStats();
  s = recordResult(s, true, 3);
  s = recordResult(s, true, 4);
  assert.equal(s.streak, 2);
  assert.deepEqual(s.dist, [0, 0, 1, 1, 0, 0]);
  s = recordResult(s, false, 6);
  assert.equal(s.streak, 0);
  assert.equal(s.maxStreak, 2);
  assert.equal(s.played, 3);
  assert.equal(s.wins, 2);
});

test('share text', () => {
  const text = shareText([scoreGuess('melon', 'lemon'), scoreGuess('lemon', 'lemon')], true);
  assert.equal(text, 'Curdle 2/6 🥛\n\n🟦🟨🟦🟨🟨\n🟨🟨🟨🟨🟨');
});

test('word lists: every answer is a valid guess and 5 letters', () => {
  assert.ok(ANSWERS.length > 500);
  for (const w of ANSWERS) {
    assert.match(w, /^[a-z]{5}$/);
    assert.ok(VALID.has(w), w);
  }
  assert.ok(VALID.has('cakes') && VALID.has('foxes'), 'generated plurals are accepted');
});

test('pickAnswer uses the random source', () => {
  assert.equal(pickAnswer(['a', 'b', 'c'], () => 0.99), 'c');
});

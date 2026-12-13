import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRoom, cleanName, join, setConnected, leave, rename,
  type, guess, pass, takeTurn, newWord, publicView, setMode, key, hereSeats,
} from '../room.js';

const valid = new Set(['lemon', 'crane', 'melon']);

// A room with two connected players: a (seat 0, holds the turn) and b (seat 1).
function twoPlayers() {
  const r = createRoom('FROG', 'lemon', 0);
  join(r, 'a', 'Kid');
  join(r, 'b', 'Grandma');
  return r;
}

test('creator takes seat 0 and the first turn', () => {
  const r = createRoom('FROG', 'lemon', 0);
  assert.deepEqual(join(r, 'a', 'Kid'), { seat: 0 });
  assert.equal(r.turn, 0);
});

test('same playerId rejoins the same seat and keeps the turn', () => {
  const r = twoPlayers();
  setConnected(r, 0, false);
  assert.deepEqual(join(r, 'a', 'Kid'), { seat: 0 });
  assert.equal(r.turn, 0);
  assert.equal(r.seats[0].connected, true);
});

test('rejoining updates the name', () => {
  const r = twoPlayers();
  join(r, 'a', 'Big Kid');
  assert.equal(r.seats[0].name, 'Big Kid');
});

test('third player takes the next empty seat (rooms hold four)', () => {
  const r = twoPlayers();
  assert.deepEqual(join(r, 'c', 'X'), { seat: 2 });
});

test('newcomer takes a disconnected seat once all four are taken', () => {
  const r = twoPlayers();
  join(r, 'c', 'C');
  join(r, 'd', 'D');
  setConnected(r, 1, false);
  assert.deepEqual(join(r, 'e', 'Grandpa'), { seat: 1 });
  assert.equal(r.seats[1].playerId, 'e');
  assert.equal(r.seats[1].connected, true);
});

test('only the turn holder can type and guess', () => {
  const r = twoPlayers();
  assert.equal(type(r, 1, 'cr'), 'not-your-turn');
  assert.equal(guess(r, 1, 'crane', valid), 'not-your-turn');
  assert.equal(type(r, 0, 'cr'), null);
  assert.equal(r.current, 'cr');
});

test('guess is scored, clears current, and can win', () => {
  const r = twoPlayers();
  type(r, 0, 'lem');
  assert.equal(guess(r, 0, 'lemon', valid), null);
  assert.deepEqual(r.guesses, ['lemon']);
  assert.equal(r.scores[0].length, 5);
  assert.ok(r.over && r.won);
  assert.equal(r.current, '');
});

test('rejects short and unknown words', () => {
  const r = twoPlayers();
  assert.equal(guess(r, 0, 'lem', valid), 'too-short');
  assert.equal(guess(r, 0, 'zzzzz', valid), 'not-a-word');
  assert.deepEqual(r.guesses, []);
});

test('six misses ends the game lost', () => {
  const r = twoPlayers();
  setConnected(r, 1, false); // otherwise auto-pass alternates the turn between guesses
  for (let i = 0; i < 6; i++) assert.equal(guess(r, 0, 'crane', valid), null);
  assert.ok(r.over);
  assert.ok(!r.won);
  assert.equal(guess(r, 0, 'crane', valid), 'game-over');
  assert.equal(type(r, 0, 'a'), 'game-over');
});

test('pass moves the turn and clears current', () => {
  const r = twoPlayers();
  type(r, 0, 'me');
  assert.equal(pass(r, 0), null);
  assert.equal(r.turn, 1);
  assert.equal(r.current, '');
  assert.equal(pass(r, 0), 'not-your-turn');
});

test('pass with no one else is refused', () => {
  const r = createRoom('FROG', 'lemon', 0);
  join(r, 'a', 'Kid');
  assert.equal(pass(r, 0), 'no-one-to-pass-to');
});

test('take turn works any time in turns mode, even while the holder is here', () => {
  const r = twoPlayers();
  r.current = 'ab';
  assert.equal(takeTurn(r, 1), null);
  assert.equal(r.turn, 1);
  assert.equal(r.current, '');
  setConnected(r, 0, false);
  assert.equal(takeTurn(r, 0), null);
  assert.equal(r.turn, 0);
});

test('take turn is a no-op for the holder and refused after the game', () => {
  const r = twoPlayers();
  r.current = 'ab';
  assert.equal(takeTurn(r, 0), null);
  assert.equal(r.current, 'ab');
  r.over = true;
  assert.equal(takeTurn(r, 1), 'game-over');
  assert.equal(r.turn, 0);
});

test('leaving hands the turn over', () => {
  const r = twoPlayers();
  leave(r, 0);
  assert.equal(r.turn, 1);
  assert.equal(r.seats[0], null);
});

test('leaving as holder clears the row in take-turns but keeps the shared row in free', () => {
  const r = twoPlayers();
  r.current = 'lem';
  leave(r, 0);
  assert.equal(r.current, '');

  const f = twoPlayers();
  setMode(f, 0, 'free');
  key(f, 0, 'l');
  key(f, 1, 'e');
  leave(f, 0); // seat 0 still holds the (unused) turn in free mode
  assert.equal(f.turn, 1);
  assert.equal(f.current, 'le');
});

test('leaving as the last player leaves no turn, and the next joiner gets it', () => {
  const r = createRoom('FROG', 'lemon', 0);
  join(r, 'a', 'Kid');
  leave(r, 0);
  assert.equal(r.turn, null);
  assert.deepEqual(join(r, 'b', 'Grandma'), { seat: 0 });
  assert.equal(r.turn, 0);
});

test('publicView hides the answer until over and has no player ids', () => {
  const r = twoPlayers();
  const view = publicView(r);
  assert.equal(view.answer, null);
  assert.ok(!JSON.stringify(view).includes('"a"'));
  assert.ok(!JSON.stringify(view).includes('playerId'));
  guess(r, 0, 'lemon', valid);
  assert.equal(publicView(r).answer, 'lemon');
});

test('newWord only after the game is over, keeps the turn', () => {
  const r = twoPlayers();
  assert.equal(newWord(r, 0, 'melon'), 'not-over');
  guess(r, 0, 'lemon', valid);
  assert.equal(newWord(r, 0, 'melon'), null);
  assert.deepEqual(r.guesses, []);
  assert.deepEqual(r.scores, []);
  assert.ok(!r.over && !r.won);
  assert.equal(r.answer, 'melon');
  assert.equal(r.turn, 0);
});

test('cleanName trims, caps at 16, rejects empty', () => {
  assert.equal(cleanName('  Grandma   Jo '), 'Grandma Jo');
  assert.equal(cleanName('x'.repeat(30)).length, 16);
  assert.equal(cleanName('   '), null);
  assert.equal(cleanName(42), null);
});

test('cleanName strips control and format characters', () => {
  assert.equal(cleanName('​‌‍﻿'), null); // zero-width only
  assert.equal(cleanName('‮Ann‬ ⁦Jo⁩'), 'Ann Jo'); // bidi overrides/isolates
  assert.equal(cleanName('Gran\tJo\n'), 'Gran Jo'); // whitespace controls still separate words
  assert.equal(cleanName('Bo\u0000b'), 'Bob');
  assert.equal(cleanName('\u200d\ufe0f\u0301'), null); // joiner, selector, mark: nothing visible
});

test('cleanName keeps combined emoji whole', () => {
  const family = '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}'; // 👨‍👩‍👧
  const heart = '\u2764\ufe0f'; // ❤️ (variation selector)
  const wave = '\u{1F44B}\u{1F3FD}'; // 👋🏽 (skin tone)
  assert.equal(cleanName(`Gran ${family}`), `Gran ${family}`);
  assert.equal(cleanName(`Jo ${heart} ${wave}`), `Jo ${heart} ${wave}`);
  // A joiner that isn't between two emoji is still stripped.
  assert.equal(cleanName('A\u200dnn\u200d'), 'Ann');
});

test('cleanName caps at 16 characters, never splitting an emoji', () => {
  const family = '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}';
  const name = cleanName(`${'x'.repeat(15)}${family}${family}`);
  assert.equal(name, `${'x'.repeat(15)}${family}`);
  assert.equal(cleanName('\u{1F600}'.repeat(20)), '\u{1F600}'.repeat(16));
  assert.equal(cleanName('\u00e9'.repeat(20)), '\u00e9'.repeat(16));
});

test('rename validates and updates the name', () => {
  const r = twoPlayers();
  assert.equal(rename(r, 0, '  Zed '), null);
  assert.equal(r.seats[0].name, 'Zed');
  assert.equal(rename(r, 0, '  '), 'bad-name');
});

test('type rejects non-letters and over-length', () => {
  const r = twoPlayers();
  assert.equal(type(r, 0, 'ab1'), 'bad-input');
  assert.equal(type(r, 0, 'abcdef'), 'bad-input');
  assert.equal(type(r, 0, 'ABC'), 'bad-input');
});

// ---- Play modes: take-turns auto-pass and free-for-all ----

test('new room is take-turns, and publicView exposes mode and modeBy', () => {
  const r = twoPlayers();
  assert.equal(r.mode, 'turns');
  assert.equal(r.modeBy, null);
  assert.equal(publicView(r).mode, 'turns');
  assert.equal(publicView(r).modeBy, null);
});

test('publicView reports turns for a room saved without a mode', () => {
  const r = twoPlayers();
  delete r.mode;
  assert.equal(publicView(r).mode, 'turns');
});

test('turns: an accepted guess passes to a connected other player', () => {
  const r = twoPlayers();
  assert.equal(guess(r, 0, 'crane', valid), null);
  assert.equal(r.turn, 1);
});

test('turns: the turn stays when the other player is away', () => {
  const r = twoPlayers();
  setConnected(r, 1, false);
  guess(r, 0, 'crane', valid);
  assert.equal(r.turn, 0);
});

test('turns: the turn stays when there is no other seat', () => {
  const r = createRoom('FROG', 'lemon', 0);
  join(r, 'a', 'Kid');
  guess(r, 0, 'crane', valid);
  assert.equal(r.turn, 0);
});

test('turns: no pass when the guess wins or is the sixth miss', () => {
  const r = twoPlayers();
  guess(r, 0, 'lemon', valid);
  assert.equal(r.won, true);
  assert.equal(r.turn, 0);

  const r2 = twoPlayers();
  r2.guesses = ['crane', 'crane', 'crane', 'crane', 'crane'];
  guess(r2, 0, 'melon', valid);
  assert.equal(r2.over, true);
  assert.equal(r2.turn, 0);
});

test('turns: a rejected word does not pass the turn', () => {
  const r = twoPlayers();
  assert.equal(guess(r, 0, 'zzzzz', valid), 'not-a-word');
  assert.equal(r.turn, 0);
});

test('setMode switches modes and records who did it', () => {
  const r = twoPlayers();
  assert.equal(setMode(r, 1, 'free'), null);
  assert.equal(r.mode, 'free');
  assert.equal(r.modeBy, 1);
  assert.equal(setMode(r, 0, 'turns'), null);
  assert.equal(r.mode, 'turns');
  assert.equal(r.modeBy, 0);
  assert.equal(r.turn, 0);
  assert.equal(setMode(r, 0, 'x'), 'bad-mode');
});

test('setMode to the current mode changes nothing', () => {
  const r = twoPlayers();
  r.turn = 1;
  assert.equal(setMode(r, 0, 'turns'), null);
  assert.equal(r.modeBy, null);
  assert.equal(r.turn, 1);
  setMode(r, 1, 'free');
  assert.equal(setMode(r, 0, 'free'), null);
  assert.equal(r.modeBy, 1);
});

test('free: both seats key letters in call order, Backspace removes, sixth ignored', () => {
  const r = twoPlayers();
  setMode(r, 0, 'free');
  assert.equal(key(r, 0, 'c'), null);
  assert.equal(key(r, 1, 'r'), null);
  assert.equal(r.current, 'cr');
  assert.equal(key(r, 1, 'Backspace'), null);
  assert.equal(r.current, 'c');
  key(r, 0, 'Backspace');
  assert.equal(key(r, 0, 'Backspace'), null); // empty: no-op
  assert.equal(r.current, '');
  for (const k of 'cranes') assert.equal(key(r, 0, k), null);
  assert.equal(r.current, 'crane');
});

test('free: key rejects non-letters; type, pass and takeTurn are refused', () => {
  const r = twoPlayers();
  setMode(r, 0, 'free');
  assert.equal(key(r, 0, '1'), 'bad-input');
  assert.equal(key(r, 0, 'A'), 'bad-input');
  assert.equal(key(r, 0, 'ab'), 'bad-input');
  assert.equal(type(r, 0, 'abc'), 'free-mode');
  assert.equal(pass(r, 0), 'free-mode');
  assert.equal(takeTurn(r, 1), 'free-mode');
});

test('free: either seat can guess, and the shared row is the word', () => {
  const r = twoPlayers();
  setMode(r, 0, 'free');
  r.current = 'crane';
  assert.equal(guess(r, 1, 'ignored', valid), null);
  assert.deepEqual(r.guesses, ['crane']);
  assert.equal(r.current, '');
  r.current = 'cra';
  assert.equal(guess(r, 1, 'ignored', valid), 'too-short');
});

test('turns: key needs the turn; the holder can key', () => {
  const r = twoPlayers();
  assert.equal(key(r, 1, 'a'), 'not-your-turn');
  assert.equal(key(r, 0, 'a'), null);
  assert.equal(r.current, 'a');
});

// ---- Up to four players ----

function fourPlayers() {
  const r = createRoom('FROG', 'lemon', 0);
  ['a', 'b', 'c', 'd'].forEach((id) => join(r, id, id));
  return r;
}

test('four players can join; a fifth is refused or takes an away seat', () => {
  const r = fourPlayers();
  assert.equal(r.seats.length, 4);
  assert.deepEqual(join(r, 'e', 'E'), { error: 'full' });
  setConnected(r, 2, false);
  assert.deepEqual(join(r, 'e', 'E'), { seat: 2 });
});

test('a newcomer takes the first empty seat before an away one', () => {
  const r = fourPlayers();
  setConnected(r, 0, false);
  leave(r, 3);
  assert.deepEqual(join(r, 'e', 'E'), { seat: 3 });
});

test('hereSeats lists only occupied, connected seats', () => {
  const r = fourPlayers();
  setConnected(r, 1, false);
  leave(r, 2);
  assert.deepEqual(hereSeats(r), [0, 3]);
});

test('three here: an accepted guess does not auto-pass', () => {
  const r = fourPlayers();
  setConnected(r, 3, false);
  guess(r, 0, 'crane', valid);
  assert.equal(r.turn, 0);
});

test('two here among four seats: auto-pass still happens', () => {
  const r = fourPlayers();
  setConnected(r, 1, false);
  setConnected(r, 3, false);
  guess(r, 0, 'crane', valid);
  assert.equal(r.turn, 2);
});

test('pass with a target moves the turn; without one it must be unambiguous', () => {
  const r = fourPlayers();
  r.current = 'ab';
  assert.equal(pass(r, 0), 'choose-who');
  assert.equal(pass(r, 0, 2), null);
  assert.equal(r.turn, 2);
  assert.equal(r.current, '');
  assert.equal(pass(r, 2, 0), null); // back again
  assert.equal(r.turn, 0);
});

test('pass rejects self, away and unknown targets', () => {
  const r = fourPlayers();
  setConnected(r, 1, false);
  assert.equal(pass(r, 0, 1), 'bad-target');
  assert.equal(pass(r, 0, 0), 'bad-target');
  assert.equal(pass(r, 0, 7), 'bad-target');
  assert.equal(pass(r, 0, '2'), 'bad-target');
  assert.equal(r.turn, 0);
});

test('pass with only one valid target needs no target; with none it is refused', () => {
  const r = fourPlayers();
  setConnected(r, 1, false);
  setConnected(r, 3, false);
  assert.equal(pass(r, 0), null);
  assert.equal(r.turn, 2);
  setConnected(r, 0, false);
  setConnected(r, 2, false);
  setConnected(r, 2, true);
  assert.equal(pass(r, 2), 'no-one-to-pass-to');
});

test('leaving as holder passes to the next here seat, else any occupied seat', () => {
  const r = fourPlayers();
  setConnected(r, 1, false);
  leave(r, 0);
  assert.equal(r.turn, 2);

  const r2 = fourPlayers();
  setConnected(r2, 1, false);
  setConnected(r2, 2, false);
  setConnected(r2, 3, false);
  leave(r2, 0);
  assert.equal(r2.turn, 1);

  const r3 = fourPlayers();
  r3.turn = 3;
  leave(r3, 3); // wraps around to seat 0
  assert.equal(r3.turn, 0);
});

test('key after the game is over is refused in either mode', () => {
  const r = twoPlayers();
  r.over = true;
  assert.equal(key(r, 0, 'a'), 'game-over');
  setMode(r, 0, 'free');
  assert.equal(key(r, 1, 'a'), 'game-over');
});

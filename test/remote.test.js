// planRemoteUpdate: how a server view changes what the board shows.
// holdKey: which keys pressed mid-flip are kept for replay.
// showFreeGuessError: which free-mode guess errors are worth showing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRemoteUpdate, holdKey, HELD_KEYS_MAX, showFreeGuessError } from '../public/js/remote.js';

const S = (str) => [...str].map((c) => ({ c: 'correct', p: 'present', a: 'absent' })[c]);

function view(over = {}) {
  return {
    code: 'FROG',
    guesses: [],
    scores: [],
    current: '',
    over: false,
    won: false,
    answer: null,
    turn: 0,
    seats: [{ name: 'Kid', connected: true }, { name: 'Gran', connected: true }],
    ...over,
  };
}

const fresh = { guesses: [], scores: [], over: false, turn: null };

test('turn holder keeps their own letters over an older echo (Review Focus 1)', () => {
  const local = { guesses: [], scores: [], over: false, turn: 0 };
  const plan = planRemoteUpdate(local, view({ turn: 0, current: 'cr' }), 0);
  assert.equal(plan.current, null);
  assert.equal(plan.reset, false);
  assert.deepEqual(plan.reveal, []);
  assert.equal(plan.finish, null);
});

test('watcher takes current from the view', () => {
  const local = { guesses: [], scores: [], over: false, turn: 0 };
  const plan = planRemoteUpdate(local, view({ turn: 0, current: 'cra' }), 1);
  assert.equal(plan.current, 'cra');
});

test('not in a seat yet counts as watching', () => {
  const plan = planRemoteUpdate(fresh, view({ current: 'c' }), null);
  assert.equal(plan.current, 'c');
});

test('the turn just passed to me: take the server current once', () => {
  const local = { guesses: [], scores: [], over: false, turn: 1 };
  const plan = planRemoteUpdate(local, view({ turn: 0, current: '' }), 0);
  assert.equal(plan.current, '');
});

test('first view after entering: take the server current even on my turn', () => {
  const plan = planRemoteUpdate(fresh, view({ turn: 0, current: 'sh' }), 0);
  assert.equal(plan.current, 'sh');
});

test('my own accepted guess clears my letters', () => {
  const local = { guesses: [], scores: [], over: false, turn: 0 };
  const plan = planRemoteUpdate(local, view({ guesses: ['crane'], scores: [S('aaaaa')] }), 0);
  assert.equal(plan.current, '');
});

test('several new guesses are all revealed, in order (Review Focus 2)', () => {
  const local = { guesses: ['crane'], scores: [S('aaaaa')], over: false, turn: 0 };
  const v = view({
    guesses: ['crane', 'shout', 'pilot'],
    scores: [S('aaaaa'), S('apaaa'), S('ccaaa')],
  });
  const plan = planRemoteUpdate(local, v, 1);
  assert.deepEqual(plan.reveal, [
    { row: 1, guess: 'shout', score: S('apaaa') },
    { row: 2, guess: 'pilot', score: S('ccaaa') },
  ]);
  assert.equal(plan.reset, false);
});

test('a shorter guesses list means a new word: reset', () => {
  const local = { guesses: ['crane', 'lemon'], scores: [S('aaaaa'), S('ccccc')], over: true, turn: 0 };
  const plan = planRemoteUpdate(local, view({ guesses: [], scores: [] }), 0);
  assert.equal(plan.reset, true);
  assert.deepEqual(plan.reveal, []);
  assert.equal(plan.current, '');
  assert.equal(plan.finish, null);
});

test('a new word already guessed into while away: reset, then reveal from row 0', () => {
  const local = { guesses: ['crane', 'lemon'], scores: [S('aaaaa'), S('ccccc')], over: true, turn: 0 };
  const v = view({ guesses: ['shout', 'pilot', 'dizzy'], scores: [S('aaaaa'), S('aaaaa'), S('aaaaa')] });
  const plan = planRemoteUpdate(local, v, 0);
  assert.equal(plan.reset, true);
  assert.deepEqual(plan.reveal.map((r) => r.row), [0, 1, 2]);
});

test('a new word that happens to start with the same guess still resets', () => {
  const local = { guesses: ['crane', 'lemon'], scores: [S('aaaaa'), S('ccccc')], over: true, turn: 0 };
  const v = view({ guesses: ['crane', 'lemon'], scores: [S('aaaaa'), S('aaaaa')], over: false });
  assert.equal(planRemoteUpdate(local, v, 0).reset, true);
});

test('a missed new word that opens with the same guess resets on the score', () => {
  // The watcher never saw the old game end: local isn't over, and the new
  // game's first guess is the same word, scored against a different answer.
  const local = { guesses: ['crane'], scores: [S('aaaaa')], over: false, turn: 0 };
  const v = view({ guesses: ['crane', 'shout'], scores: [S('pacaa'), S('aaaaa')] });
  const plan = planRemoteUpdate(local, v, 1);
  assert.equal(plan.reset, true);
  assert.deepEqual(plan.reveal.map((r) => [r.row, r.score]), [[0, S('pacaa')], [1, S('aaaaa')]]);
});

test('same guesses with the same scores is the same game: no reset', () => {
  const local = { guesses: ['crane'], scores: [S('aaaaa')], over: false, turn: 0 };
  const v = view({ guesses: ['crane', 'shout'], scores: [S('aaaaa'), S('apaaa')] });
  assert.equal(planRemoteUpdate(local, v, 1).reset, false);
});

test('finish fires once when over becomes true, not on later identical views', () => {
  const local = { guesses: ['crane'], scores: [S('aaaaa')], over: false, turn: 0 };
  const v = view({
    guesses: ['crane', 'lemon'], scores: [S('aaaaa'), S('ccccc')], over: true, won: true, answer: 'lemon',
  });
  const first = planRemoteUpdate(local, v, 1);
  assert.deepEqual(first.finish, { won: true });

  // After applying: the board now has both rows and is over.
  const after = { guesses: ['crane', 'lemon'], scores: [S('aaaaa'), S('ccccc')], over: true, turn: 0 };
  const again = planRemoteUpdate(after, v, 1);
  assert.equal(again.finish, null);
  assert.deepEqual(again.reveal, []);
  assert.equal(again.reset, false);
});

test('a loss finishes with won false', () => {
  const guesses = ['aaaaa', 'bbbbb', 'ccccc', 'ddddd', 'eeeee', 'fffff'];
  const scores = guesses.map(() => S('aaaaa'));
  const local = { guesses: guesses.slice(0, 5), scores: scores.slice(0, 5), over: false, turn: 1 };
  const plan = planRemoteUpdate(local, view({ guesses, scores, over: true, won: false, answer: 'lemon' }), 0);
  assert.deepEqual(plan.finish, { won: false });
  assert.equal(plan.reveal.length, 1);
});

test('joining a finished game reveals every row and finishes', () => {
  const v = view({ guesses: ['crane', 'lemon'], scores: [S('aaaaa'), S('ccccc')], over: true, won: true, answer: 'lemon' });
  const plan = planRemoteUpdate(fresh, v, 1);
  assert.equal(plan.reveal.length, 2);
  assert.deepEqual(plan.finish, { won: true });
});

test('does not mutate its inputs', () => {
  const local = { guesses: ['crane'], scores: [S('aaaaa')], over: false, turn: 0 };
  const v = view({ guesses: ['crane', 'shout'], scores: [S('aaaaa'), S('aaaaa')] });
  const before = JSON.stringify([local, v]);
  planRemoteUpdate(local, v, 0);
  assert.equal(JSON.stringify([local, v]), before);
});

// ---------- Free for all ----------

test('free mode: no keys in flight takes the server row, even on my turn', () => {
  const local = { guesses: [], scores: [], over: false, turn: 0, pendingKeys: 0 };
  const plan = planRemoteUpdate(local, view({ mode: 'free', turn: 0, current: 'crx' }), 0);
  assert.equal(plan.current, 'crx');
});

test('free mode: my keys in flight keep my local letters, turn or not', () => {
  const local = { guesses: [], scores: [], over: false, turn: 1, pendingKeys: 2 };
  const plan = planRemoteUpdate(local, view({ mode: 'free', turn: 1, current: 'c' }), 0);
  assert.equal(plan.current, null);
});

test('free mode: a reveal takes the server row even with keys in flight', () => {
  const local = { guesses: [], scores: [], over: false, turn: 0, pendingKeys: 1 };
  const v = view({ mode: 'free', guesses: ['crane'], scores: [S('aaaaa')], current: 'x' });
  assert.equal(planRemoteUpdate(local, v, 0).current, 'x');
});

test('free mode: a reset takes the server row even with keys in flight', () => {
  const local = { guesses: ['crane'], scores: [S('aaaaa')], over: true, turn: 0, pendingKeys: 1 };
  const plan = planRemoteUpdate(local, view({ mode: 'free', current: '' }), 0);
  assert.equal(plan.reset, true);
  assert.equal(plan.current, '');
});

test('turns mode ignores pendingKeys; a view without mode is turns', () => {
  const local = { guesses: [], scores: [], over: false, turn: 0, pendingKeys: 3 };
  assert.equal(planRemoteUpdate(local, view({ turn: 0, current: 'cr' }), 1).current, 'cr');
  assert.equal(planRemoteUpdate(local, view({ mode: 'turns', turn: 0, current: 'cr' }), 0).current, null);
});

// ---------- keys held mid-flip ----------

test('keys pressed mid-flip are held in order, Enter included after letters', () => {
  const held = [];
  for (const k of ['c', 'r', 'Backspace', 'a', 'Enter']) assert.equal(holdKey(held, k), true);
  assert.deepEqual(held, ['c', 'r', 'Backspace', 'a', 'Enter']);
});

test('an Enter before any held letter is dropped (a repeat of the guessing Enter)', () => {
  const held = [];
  assert.equal(holdKey(held, 'Enter'), false);
  assert.equal(holdKey(held, 'Backspace'), true);
  assert.equal(holdKey(held, 'Enter'), false);
  assert.deepEqual(held, ['Backspace']);
});

test('held keys stop at the cap', () => {
  const held = [];
  for (let i = 0; i < HELD_KEYS_MAX + 5; i++) holdKey(held, 'a');
  assert.equal(held.length, HELD_KEYS_MAX);
  assert.equal(holdKey(held, 'b'), false);
});

// ---- showFreeGuessError ----

test('free guess: success shows nothing', () => {
  assert.equal(showFreeGuessError({ ok: true }, 2, 3), false);
  assert.equal(showFreeGuessError(null, 2, 2), false);
});

test('free guess: an error with no new guess since Enter is shown', () => {
  assert.equal(showFreeGuessError({ error: 'too-short' }, 2, 2), true);
  assert.equal(showFreeGuessError({ error: 'not-a-word' }, 0, 0), true);
});

test('free guess: both pressed Enter and the other guess went in first: stay quiet', () => {
  // The state broadcast (3 guesses) beat our too-short ack for the emptied row.
  assert.equal(showFreeGuessError({ error: 'too-short' }, 2, 3), false);
  assert.equal(showFreeGuessError({ error: 'not-a-word' }, 2, 3), false);
});

test('free guess: a new word (fewer guesses) does not hide a real error', () => {
  assert.equal(showFreeGuessError({ error: 'too-short' }, 4, 0), true);
});

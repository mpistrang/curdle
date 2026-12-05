// Pure game rules: no DOM, so they can be tested with `node --test`.

export const WORD_LENGTH = 5;
export const MAX_GUESSES = 6;

/**
 * Score a guess against the answer.
 * Returns an array of 'correct' | 'present' | 'absent', one per letter.
 *
 * Repeated letters are the subtle part: each answer letter can "pay out" only
 * once. Exact matches are claimed first, so guessing "lemon" for "eerie"
 * marks only as many e's as the answer has left to give.
 */
export function scoreGuess(guess, answer) {
  const result = Array(WORD_LENGTH).fill('absent');
  const remaining = {};

  for (let i = 0; i < WORD_LENGTH; i++) {
    if (guess[i] === answer[i]) result[i] = 'correct';
    else remaining[answer[i]] = (remaining[answer[i]] || 0) + 1;
  }
  for (let i = 0; i < WORD_LENGTH; i++) {
    if (result[i] === 'correct') continue;
    const ch = guess[i];
    if (remaining[ch] > 0) {
      result[i] = 'present';
      remaining[ch]--;
    }
  }
  return result;
}

const RANK = { absent: 1, present: 2, correct: 3 };

/** Best-known state per letter, for colouring the on-screen keyboard. */
export function keyStates(guesses, scores) {
  const states = {};
  guesses.forEach((g, r) => {
    [...g].forEach((ch, i) => {
      const s = scores[r][i];
      if (!states[ch] || RANK[s] > RANK[states[ch]]) states[ch] = s;
    });
  });
  return states;
}

export function pickAnswer(answers, random = Math.random) {
  return answers[Math.floor(random() * answers.length)];
}

/**
 * Stats live in localStorage. A game only counts once it is finished:
 * refreshing mid-game gives a new word and is not recorded as a loss.
 */
export function emptyStats() {
  return { played: 0, wins: 0, streak: 0, maxStreak: 0, dist: [0, 0, 0, 0, 0, 0] };
}

export function recordResult(stats, won, guessCount) {
  const s = { ...stats, dist: [...stats.dist] };
  s.played++;
  if (won) {
    s.wins++;
    s.streak++;
    s.maxStreak = Math.max(s.maxStreak, s.streak);
    s.dist[guessCount - 1]++;
  } else {
    s.streak = 0;
  }
  return s;
}

const EMOJI = { correct: '🟨', present: '🟦', absent: '⬜' };

export function shareText(scores, won) {
  const head = `Curdle ${won ? scores.length : 'X'}/${MAX_GUESSES} ${won ? '🥛' : '🧀'}`;
  return [head, '', ...scores.map((row) => row.map((s) => EMOJI[s]).join(''))].join('\n');
}

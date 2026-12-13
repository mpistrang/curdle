// Collab mode: decides how a server view changes the board. Pure (no DOM) so
// the tricky cases are pinned by node tests; app.js does the drawing.

/**
 * @param local  What the board shows now: { guesses: string[], scores: string[][],
 *               over: boolean, turn: number|null, pendingKeys: number } where
 *               `turn` is the last view's turn (null before the first view) and
 *               `pendingKeys` counts free-mode keys sent but not yet acked.
 * @param view   The server's public view.
 * @param mySeat This player's seat, or null when not seated.
 * @returns {{
 *   reset: boolean,                     // new word: clear the board first
 *   reveal: { row, guess, score }[],    // rows to flip, in order
 *   current: string | null,             // letters to show; null = keep local
 *   finish: null | { won: boolean },    // the game just ended
 * }}
 */
export function planRemoteUpdate(local, view, mySeat) {
  // A new word replaces the guess list. Normally it's shorter, but while we
  // were away the next game may already have caught up, so also compare
  // contents, and treat "was over, now isn't" as new. Same guesses can still
  // be a new word (a family's usual starter), but then their scores differ.
  const sameRow = (g, i) =>
    view.guesses[i] === g && view.scores[i]?.join() === local.scores[i]?.join();
  const reset =
    view.guesses.length < local.guesses.length ||
    !local.guesses.every(sameRow) ||
    (local.over && !view.over);

  const shown = reset ? 0 : local.guesses.length;
  const reveal = view.guesses.slice(shown).map((guess, i) => ({
    row: shown + i,
    guess,
    score: view.scores[shown + i],
  }));

  // The turn holder's own letters win: views echoing their keystrokes arrive
  // late, and taking them would drop letters typed since (Review Focus 1).
  // Take the server's letters when anything else moved, though: a new row
  // (their guess went in), a new word, or the turn only just became theirs.
  // Free for all: anyone types, so turns don't matter. Keep our own letters
  // only while some of our keys are still unanswered (their echoes are on the
  // way); once none are, the server's row is the truth and may hold the other
  // player's letters too.
  const moved = reset || reveal.length > 0;
  let keepLocal;
  if (view.mode === 'free') {
    keepLocal = local.pendingKeys > 0 && !moved;
  } else {
    const myTurn = mySeat !== null && view.turn === mySeat;
    keepLocal = myTurn && local.turn === mySeat && !moved;
  }

  const wasOver = local.over && !reset;
  return {
    reset,
    reveal,
    current: keepLocal ? null : view.current,
    finish: view.over && !wasOver ? { won: view.won } : null,
  };
}

// Pure room rules for collab mode: no sockets, no Redis, no clock reads.
// The server wires these up; keeping them I/O-free makes them testable with
// `node --test`. Mutating functions change `room` in place and return null on
// success or an error string, so callers can pass the string straight to the client.

import { scoreGuess, MAX_GUESSES, WORD_LENGTH } from '../public/js/game.js';

export const MAX_SEATS = 4;
const NAME_MAX = 16; // user-perceived characters (graphemes), not UTF-16 units
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function createRoom(code, answer, now) {
  return {
    code,
    answer,
    guesses: [],
    scores: [],
    current: '',
    over: false,
    won: false,
    seats: Array(MAX_SEATS).fill(null),
    turn: null,
    // 'turns' (one typist at a time) or 'free' (everyone types into one row).
    mode: 'turns',
    modeBy: null, // seat that last changed the mode, so clients can say who did
    updatedAt: now,
  };
}

/**
 * Strip control/format characters, collapse whitespace, trim, cap at 16
 * characters. null when nothing visible is left.
 */
export function cleanName(input) {
  if (typeof input !== 'string') return null;
  // Zero-width and bidi characters (Unicode category C) could make an
  // invisible name or reorder the text around it on the other player's screen.
  // Tabs and newlines are also category C, so turn whitespace into spaces first.
  // The zero-width joiner is category C too but glues emoji like 👨‍👩‍👧
  // together, so it stays, but only between two emoji. (Variation selectors
  // such as U+FE0F are category M, so they were never stripped.)
  const cleaned = input
    .replace(/\s/g, ' ')
    .replace(/[^\P{C}\u200d]/gu, '')
    .replace(/(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f])\u200d|\u200d(?!\p{Extended_Pictographic})/gu, '')
    .replace(/ +/g, ' ')
    .trim();
  // Cap by grapheme so an emoji (several code units) is never cut in half.
  const name = Array.from(graphemes.segment(cleaned), (g) => g.segment)
    .slice(0, NAME_MAX)
    .join('')
    .trim();
  // Combining marks or variation selectors alone would still be invisible.
  return /[\p{L}\p{N}\p{S}\p{P}]/u.test(name) ? name : null;
}

export function join(room, playerId, name) {
  const returning = room.seats.findIndex((s) => s && s.playerId === playerId);
  // Order matters: own seat first (so a refresh never loses it), then an empty
  // seat, then one whose holder has dropped off.
  let seat = returning;
  if (seat === -1) seat = room.seats.findIndex((s) => s === null);
  if (seat === -1) seat = room.seats.findIndex((s) => s.connected === false);
  if (seat === -1) return { error: 'full' };

  room.seats[seat] = { playerId, name, connected: true };
  if (room.turn === null) room.turn = seat;
  return { seat };
}

export function setConnected(room, seat, connected) {
  if (room.seats[seat]) room.seats[seat].connected = connected;
}

/** Seats that are occupied and connected: who can actually be played with now. */
export function hereSeats(room) {
  const here = [];
  room.seats.forEach((s, i) => {
    if (s && s.connected) here.push(i);
  });
  return here;
}

export function leave(room, seat) {
  room.seats[seat] = null;
  if (room.turn !== seat) return;
  // Next player here, in seat order after the leaver (wrapping); failing that,
  // anyone still seated; failing that, nobody.
  const order = room.seats.map((_, i) => (seat + 1 + i) % room.seats.length);
  const next = order.find((i) => room.seats[i]?.connected) ?? order.find((i) => room.seats[i]);
  room.turn = next ?? null;
  // Take turns: the half-typed row was the leaver's, so it goes with them.
  // Free for all: the row is everyone's, so it stays for whoever is left.
  if (!isFree(room)) room.current = '';
}

export function rename(room, seat, name) {
  const clean = cleanName(name);
  if (!clean) return 'bad-name';
  room.seats[seat].name = clean;
  return null;
}

// Shared gate for actions only the turn holder may take while a game runs.
function turnError(room, seat) {
  if (room.over) return 'game-over';
  if (room.turn !== seat) return 'not-your-turn';
  return null;
}

// Rooms saved before modes existed have no `mode`; they play as take-turns.
const isFree = (room) => room.mode === 'free';

/** Either player may switch; re-selecting the current mode is a quiet success. */
export function setMode(room, seat, mode) {
  if (mode !== 'turns' && mode !== 'free') return 'bad-mode';
  if (mode === (room.mode ?? 'turns')) return null;
  room.mode = mode;
  room.modeBy = seat;
  // Back in take-turns the switcher holds the turn, so someone clearly has it.
  if (mode === 'turns') room.turn = seat;
  return null;
}

export function type(room, seat, current) {
  if (isFree(room)) return 'free-mode'; // free mode types per key, never whole rows
  const err = turnError(room, seat);
  if (err) return err;
  if (typeof current !== 'string' || !/^[a-z]{0,5}$/.test(current)) return 'bad-input';
  room.current = current;
  return null;
}

/**
 * One keystroke on the shared row. Applying keys one at a time on the server
 * (instead of replacing the row) is what lets two people type at once.
 */
export function key(room, seat, k) {
  if (room.over) return 'game-over';
  if (!isFree(room) && room.turn !== seat) return 'not-your-turn';
  if (k === 'Backspace') {
    room.current = room.current.slice(0, -1);
  } else if (typeof k === 'string' && /^[a-z]$/.test(k)) {
    if (room.current.length < WORD_LENGTH) room.current += k;
  } else {
    return 'bad-input';
  }
  return null;
}

export function guess(room, seat, word, valid) {
  const free = isFree(room);
  // In free mode anyone may submit, and the shared row is the word.
  const err = free ? (room.over ? 'game-over' : null) : turnError(room, seat);
  if (err) return err;
  if (free) word = room.current;
  if (typeof word !== 'string' || word.length < WORD_LENGTH) return 'too-short';
  if (!valid.has(word)) return 'not-a-word';

  room.guesses.push(word);
  room.scores.push(scoreGuess(word, room.answer));
  room.current = '';
  if (word === room.answer) {
    room.over = true;
    room.won = true;
  } else if (room.guesses.length >= MAX_GUESSES) {
    room.over = true;
  }
  // Auto-pass only when it's unambiguous: the guesser plus exactly one other
  // player here. With 3-4 here the holder chooses (see pass); with nobody else
  // here the turn stays, since passing to an away player would stall the game.
  if (!free && !room.over) {
    const here = hereSeats(room);
    if (here.length === 2 && here.includes(seat)) room.turn = here.find((i) => i !== seat);
  }
  return null;
}

/** `to` is optional when exactly one other player is here. */
export function pass(room, seat, to) {
  if (isFree(room)) return 'free-mode';
  const err = turnError(room, seat);
  if (err) return err;
  const targets = hereSeats(room).filter((i) => i !== seat);
  if (targets.length === 0) return 'no-one-to-pass-to';
  if (to === undefined || to === null) {
    if (targets.length > 1) return 'choose-who';
    to = targets[0];
  }
  if (!targets.includes(to)) return 'bad-target';
  room.turn = to;
  room.current = '';
  return null;
}

/** Take the turn at any time, even from a holder who is here. */
export function takeTurn(room, seat) {
  if (isFree(room)) return 'free-mode';
  if (room.over) return 'game-over';
  if (room.turn === seat) return null;
  room.turn = seat;
  room.current = '';
  return null;
}

export function newWord(room, seat, answer) {
  if (!room.over) return 'not-over';
  room.answer = answer;
  room.guesses = [];
  room.scores = [];
  room.current = '';
  room.over = false;
  room.won = false;
  return null;
}

/** What clients may see: no playerIds (they're credentials) and no answer mid-game. */
export function publicView(room) {
  return {
    code: room.code,
    guesses: room.guesses,
    scores: room.scores,
    current: room.current,
    over: room.over,
    won: room.won,
    answer: room.over ? room.answer : null,
    turn: room.turn,
    mode: room.mode ?? 'turns',
    modeBy: room.modeBy ?? null,
    seats: room.seats.map((s) => (s ? { name: s.name, connected: s.connected } : null)),
  };
}

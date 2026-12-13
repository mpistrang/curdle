// Pure room rules for collab mode: no sockets, no Redis, no clock reads.
// The server wires these up; keeping them I/O-free makes them testable with
// `node --test`. Mutating functions change `room` in place and return null on
// success or an error string, so callers can pass the string straight to the client.

import { scoreGuess, MAX_GUESSES, WORD_LENGTH } from '../public/js/game.js';

const NAME_MAX = 16;

export function createRoom(code, answer, now) {
  return {
    code,
    answer,
    guesses: [],
    scores: [],
    current: '',
    over: false,
    won: false,
    seats: [null, null],
    turn: null,
    updatedAt: now,
  };
}

/** Trim, collapse whitespace, cap length. null when nothing is left. */
export function cleanName(input) {
  if (typeof input !== 'string') return null;
  const name = input.trim().replace(/\s+/g, ' ').slice(0, NAME_MAX).trim();
  return name || null;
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

export function leave(room, seat) {
  room.seats[seat] = null;
  if (room.turn !== seat) return;
  const other = 1 - seat;
  room.turn = room.seats[other] ? other : null;
  room.current = '';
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

export function type(room, seat, current) {
  const err = turnError(room, seat);
  if (err) return err;
  if (typeof current !== 'string' || !/^[a-z]{0,5}$/.test(current)) return 'bad-input';
  room.current = current;
  return null;
}

export function guess(room, seat, word, valid) {
  const err = turnError(room, seat);
  if (err) return err;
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
  return null;
}

export function pass(room, seat) {
  const err = turnError(room, seat);
  if (err) return err;
  const other = 1 - seat;
  if (!room.seats[other]) return 'no-one-to-pass-to';
  room.turn = other;
  room.current = '';
  return null;
}

/** Lets the remaining player carry on when the turn holder has gone quiet. */
export function takeTurn(room, seat) {
  const holder = room.turn === null ? null : room.seats[room.turn];
  if (holder && holder.connected) return 'holder-is-here';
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
    seats: room.seats.map((s) => (s ? { name: s.name, connected: s.connected } : null)),
  };
}

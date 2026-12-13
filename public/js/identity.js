// Who this browser is in collab mode: a random id (the server's only notion of
// "same player") and the last display name. Private browsing or blocked storage
// can throw, so each value falls back to memory for the life of the page.

const ID_KEY = 'curdle-player-id';
const NAME_KEY = 'curdle-name';

let memoryId = null;
let memoryName = null;

function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the in-memory copy still serves this page load.
  }
}

export function getPlayerId() {
  const stored = read(ID_KEY);
  if (stored) return stored;
  // Reuse the in-memory id so a failed write doesn't mint a new player each call.
  memoryId ??= crypto.randomUUID();
  write(ID_KEY, memoryId);
  return memoryId;
}

export function getName() {
  return read(NAME_KEY) ?? memoryName;
}

export function setName(name) {
  memoryName = name;
  write(NAME_KEY, name);
}

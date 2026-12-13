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
  memoryId ??= randomId();
  write(ID_KEY, memoryId);
  return memoryId;
}

// crypto.randomUUID only exists in secure contexts, so a phone opening the
// dev server over plain http on the LAN doesn't have it. getRandomValues works
// everywhere; set the version-4 and variant bits so it is still a real UUID.
function randomId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function getName() {
  return read(NAME_KEY) ?? memoryName;
}

export function setName(name) {
  memoryName = name;
  write(NAME_KEY, name);
}

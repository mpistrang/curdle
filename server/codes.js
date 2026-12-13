// Room codes: short, shoutable words kids can read aloud over a call.
// Kid-friendly four-letter words only; the fallback suffix is 2-9 so it never
// looks like O/0 or I/l/1.

export const CODE_WORDS = [
  'FROG', 'MILK', 'TACO', 'BEAR', 'CAKE', 'DUCK', 'FISH', 'GOAT', 'HAWK', 'JAZZ',
  'KITE', 'LAMB', 'MOON', 'NEST', 'OWLS', 'PLUM', 'QUIZ', 'RAIN', 'SNOW', 'TREE',
  'STAR', 'WAVE', 'YARN', 'BELL', 'CORN', 'DOVE', 'FERN', 'GOLD', 'HILL', 'JUMP',
  'LEAF', 'MINT', 'NOTE', 'OATS', 'PEAR', 'ROSE', 'SAND', 'TOAD', 'VINE', 'WOLF',
  'BEAN', 'CLAM', 'DUNE', 'FIGS', 'BOAT', 'COOK', 'DRUM', 'FARM', 'LAKE', 'PONY',
  'SOUP', 'TENT',
];

const CODE_PATTERN = /^[A-Z]{4}[2-9]?$/;

/** Uppercase and trim so "frog " typed on a phone matches FROG. */
export function normalizeCode(input) {
  if (typeof input !== 'string') return null;
  const code = input.trim().toUpperCase();
  return CODE_PATTERN.test(code) ? code : null;
}

const TRIES = 20;

/**
 * Pick an unused code. Plain words first; if the busy ones keep colliding,
 * append a digit to widen the pool rather than loop forever.
 */
export async function pickCode(isTaken, random = Math.random) {
  const word = () => CODE_WORDS[Math.floor(random() * CODE_WORDS.length)];
  for (let i = 0; i < TRIES; i++) {
    const code = word();
    if (!(await isTaken(code))) return code;
  }
  for (let i = 0; i < TRIES; i++) {
    const code = word() + (2 + Math.floor(random() * 8));
    if (!(await isTaken(code))) return code;
  }
  throw new Error('no free room code');
}

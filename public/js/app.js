import { ANSWERS, VALID } from './words.js';
import {
  WORD_LENGTH, MAX_GUESSES, scoreGuess, keyStates, pickAnswer,
  emptyStats, recordResult, shareText,
} from './game.js';

// ---------- timing (ms), kept in step with styles.css ----------
const FLIP_STAGGER = 280;
const FLIP_DURATION = 460;
const REVEAL_TIME = FLIP_STAGGER * (WORD_LENGTH - 1) + FLIP_DURATION;
const RESULT_DELAY = { won: 1500, lost: 2600 }; // let the scene play out first

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const STATS_KEY = 'curdle-stats';
const HELP_KEY = 'curdle-seen-help';

// Mouth shape per number of misses: content, then worried, then aghast.
const MOUTHS = [
  'M93 229 Q100 235 107 229',
  'M94 230 Q100 233.5 106 230',
  'M94 231 Q100 231.5 106 231',
  'M94 232.5 Q100 228.5 106 232.5',
  'M93 232 Q96.5 229 100 232 Q103.5 235 107 232',
  'M97 231 a3 3.6 0 1 0 6 0 a3 3.6 0 1 0 -6 0',
];
const MOUTH_LOST = 'M91 233 q2.25 -3 4.5 0 t4.5 0 t4.5 0 t4.5 0';
const MOUTH_WON = 'M91 227 Q100 239 109 227 Z';

const $ = (id) => document.getElementById(id);
const boardEl = $('board');
const keyboardEl = $('keyboard');
const scene = $('scene');

let state;
let busy = false;       // true while a row is revealing
let dripTimer = null;

// ---------- setup ----------

function newGame() {
  // A `?word=` URL parameter fixes the answer, which is handy for testing.
  const forced = new URLSearchParams(location.search).get('word')?.toLowerCase();
  state = {
    answer: forced && /^[a-z]{5}$/.test(forced) ? forced : pickAnswer(ANSWERS),
    guesses: [],
    scores: [],
    current: '',
    over: false,
    won: false,
  };
  busy = false;
  buildBoard();
  paintKeyboard();
  resetScene();
}

function buildBoard() {
  boardEl.innerHTML = '';
  for (let r = 0; r < MAX_GUESSES; r++) {
    const row = document.createElement('div');
    row.className = 'row';
    row.setAttribute('role', 'row');
    for (let c = 0; c < WORD_LENGTH; c++) {
      const tile = document.createElement('div');
      tile.className = 'tile';
      tile.setAttribute('role', 'gridcell');
      tile.style.setProperty('--i', c);
      row.append(tile);
    }
    boardEl.append(row);
  }
}

const KEY_ROWS = ['qwertyuiop', 'asdfghjkl', '+zxcvbnm-'];
const BACKSPACE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5h12v14H8l-6-7z"/><path d="M11 9l6 6M17 9l-6 6"/></svg>';

function buildKeyboard() {
  for (const letters of KEY_ROWS) {
    const row = document.createElement('div');
    row.className = 'kb-row';
    for (const ch of letters) {
      const key = document.createElement('button');
      key.className = 'key';
      key.type = 'button';
      if (ch === '+') {
        key.dataset.key = 'Enter';
        key.textContent = 'Enter';
        key.classList.add('wide');
      } else if (ch === '-') {
        key.dataset.key = 'Backspace';
        key.innerHTML = BACKSPACE_ICON;
        key.setAttribute('aria-label', 'Delete letter');
        key.classList.add('wide');
      } else {
        key.dataset.key = ch;
        key.textContent = ch;
      }
      row.append(key);
    }
    keyboardEl.append(row);
  }
  keyboardEl.addEventListener('click', (e) => {
    const key = e.target.closest('.key');
    if (!key) return;
    key.blur(); // so a later Enter on the physical keyboard doesn't re-click it
    handleKey(key.dataset.key);
  });
}

// ---------- input ----------

function handleKey(key) {
  if (busy) return;
  if (state.over) {
    if (key === 'Enter') startOver();
    return;
  }
  if (key === 'Enter') return submit();
  if (key === 'Backspace') {
    state.current = state.current.slice(0, -1);
    return paintCurrentRow();
  }
  if (/^[a-z]$/.test(key) && state.current.length < WORD_LENGTH) {
    state.current += key;
    paintCurrentRow(true);
  }
}

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (document.querySelector('dialog[open]')) return;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (key === 'Enter' || key === 'Backspace' || /^[a-z]$/.test(key)) {
    e.preventDefault();
    handleKey(key);
  }
});

function currentRowEl() {
  return boardEl.children[state.guesses.length];
}

function paintCurrentRow(popLast = false) {
  const tiles = currentRowEl().children;
  for (let i = 0; i < WORD_LENGTH; i++) {
    const ch = state.current[i] || '';
    tiles[i].textContent = ch;
    tiles[i].classList.toggle('filled', !!ch);
  }
  if (popLast) {
    const t = tiles[state.current.length - 1];
    t.style.animation = 'none';
    void t.offsetWidth; // restart the pop animation
    t.style.animation = '';
  }
}

function submit({ instant = false } = {}) {
  const guess = state.current;
  if (guess.length < WORD_LENGTH) return reject('Not enough letters');
  if (!VALID.has(guess)) return reject('Not in the word list');

  const score = scoreGuess(guess, state.answer);
  const row = currentRowEl();
  state.guesses.push(guess);
  state.scores.push(score);
  state.current = '';

  [...row.children].forEach((tile, i) => {
    tile.dataset.state = score[i];
    tile.setAttribute('aria-label', `${guess[i]}, ${describe(score[i])}`);
    if (!instant && !reducedMotion) tile.classList.add('flip');
  });

  const won = guess === state.answer;
  const lost = !won && state.guesses.length === MAX_GUESSES;
  busy = true;

  setTimeout(() => {
    busy = false;
    paintKeyboard();
    if (won) return finish(true, row, instant);
    if (lost) return finish(false, row, instant);
    setStep(state.guesses.length);
    announce(`${guess}: ${score.map(describe).join(', ')}. The lemon drops lower. ${MAX_GUESSES - state.guesses.length} guesses left.`);
  }, instant || reducedMotion ? 0 : REVEAL_TIME);
}

function describe(s) {
  return { correct: 'right spot', present: 'wrong spot', absent: 'not in word' }[s];
}

function reject(message) {
  toast(message);
  const row = currentRowEl();
  row.classList.remove('shake');
  void row.offsetWidth;
  row.classList.add('shake');
}

function paintKeyboard() {
  const states = keyStates(state.guesses, state.scores);
  keyboardEl.querySelectorAll('.key').forEach((k) => {
    const s = states[k.dataset.key];
    if (s) k.dataset.state = s;
    else delete k.dataset.state;
  });
}

// ---------- ending ----------

function finish(won, row, instant) {
  state.over = true;
  state.won = won;
  const stats = recordResult(loadStats(), won, state.guesses.length);
  saveStats(stats);

  if (won) {
    if (!reducedMotion && !instant) row.classList.add('bounce');
    sceneWon();
    announce(`Solved in ${state.guesses.length}. The lemon is flung away.`);
  } else {
    sceneCurdled();
    announce(`Out of guesses. The word was ${state.answer}. The milk has curdled.`);
  }
  setTimeout(() => showResult(), RESULT_DELAY[won ? 'won' : 'lost']);
}

function startOver() {
  $('result').close();
  newGame();
}

// ---------- scene ----------

function setStep(step) {
  scene.dataset.step = step;
  scene.style.setProperty('--step', step);
  scene.style.setProperty('--bob', `${Math.max(0.9, 3.2 - step * 0.45)}s`);
  scene.style.setProperty('--slosh', `${Math.max(1.6, 4 - step * 0.45)}s`);
  $('mouth').setAttribute('d', MOUTHS[Math.min(step, MOUTHS.length - 1)]);
  startDrips(step);
}

function resetScene() {
  scene.classList.remove('won', 'curdled', 'splashing');
  setStep(0);
}

function sceneWon() {
  stopDrips();
  scene.classList.add('won');
  $('mouth').setAttribute('d', MOUTH_WON);
}

function sceneCurdled() {
  stopDrips();
  scene.dataset.step = MAX_GUESSES;
  scene.classList.add('curdled');
  setTimeout(() => {
    scene.classList.add('splashing');
    $('mouth').setAttribute('d', MOUTH_LOST);
  }, reducedMotion ? 0 : 520);
}

// Lemon juice starts to drip once the lemon gets close, faster each miss.
function startDrips(step) {
  stopDrips();
  if (reducedMotion || step < 3) return;
  const every = { 3: 2400, 4: 1300, 5: 650 }[step];
  const lemonY = 26 + step * 17;
  const fall = 172 - lemonY - 18; // from the lemon's underside to the milk surface
  dripTimer = setInterval(() => {
    const d = document.createElementNS('http://www.w3.org/2000/svg', 'ellipse');
    d.setAttribute('class', 'drip');
    d.setAttribute('cx', (Math.random() * 16 - 8).toFixed(1));
    d.setAttribute('cy', '18');
    d.setAttribute('rx', '1.6');
    d.setAttribute('ry', '2.2');
    $('drips').append(d);
    d.animate(
      [{ transform: 'translateY(0)', opacity: 1 }, { transform: `translateY(${fall}px)`, opacity: 0.9 }],
      { duration: 260 + fall * 9, easing: 'cubic-bezier(.5,0,1,1)' },
    ).onfinish = () => d.remove();
  }, every);
}

function stopDrips() {
  clearInterval(dripTimer);
  dripTimer = null;
  $('drips').replaceChildren();
}

// ---------- stats + dialogs ----------

function loadStats() {
  // Stored data is untrusted (hand-edited, or an older format): keep only
  // non-negative whole numbers, falling back to zero.
  const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  const s = emptyStats();
  try {
    const raw = JSON.parse(localStorage.getItem(STATS_KEY)) || {};
    for (const k of ['played', 'wins', 'streak', 'maxStreak']) s[k] = count(raw[k]);
    if (Array.isArray(raw.dist)) s.dist = s.dist.map((_, i) => count(raw.dist[i]));
  } catch { /* unreadable: start fresh */ }
  return s;
}

function saveStats(stats) {
  try { localStorage.setItem(STATS_KEY, JSON.stringify(stats)); } catch { /* private mode: play on */ }
}

function showResult() {
  const stats = loadStats();
  const over = state.over;
  $('result-title').textContent = !over ? 'Your stats' : state.won ? 'Still fresh' : 'Curdled';
  // Safe as HTML: state.answer is always five lowercase letters (see newGame).
  $('result-word').innerHTML = !over ? '' : state.won
    ? `You got <strong>${state.answer}</strong> in ${state.guesses.length} ${state.guesses.length === 1 ? 'guess' : 'guesses'}.`
    : `The word was <strong>${state.answer}</strong>.`;
  $('result-word').hidden = !over;

  $('st-played').textContent = stats.played;
  $('st-win').textContent = stats.played ? Math.round((stats.wins / stats.played) * 100) : 0;
  $('st-streak').textContent = stats.streak;
  $('st-max').textContent = stats.maxStreak;

  const most = Math.max(1, ...stats.dist);
  // Built with DOM calls, not an HTML string: the counts come from localStorage,
  // and the Content-Security-Policy in render.yaml blocks inline style attributes.
  $('dist').replaceChildren(...stats.dist.map((n, i) => {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = i + 1;
    const bar = document.createElement('span');
    bar.className = 'bar';
    if (over && state.won && state.guesses.length === i + 1) bar.classList.add('this');
    bar.style.width = `${Math.max(8, (n / most) * 100)}%`;
    bar.textContent = n;
    li.append(label, bar);
    return li;
  }));

  $('share-btn').hidden = !over;
  $('again-btn').hidden = !over;
  $('close-form').hidden = over;
  $('result').showModal();
  if (over) $('again-btn').focus();
}

$('share-btn').addEventListener('click', async () => {
  const text = shareText(state.scores, state.won);
  try {
    await navigator.clipboard.writeText(text);
    toast('Result copied');
  } catch {
    toast('Copy failed. Your browser blocked the clipboard.');
  }
});
$('again-btn').addEventListener('click', startOver);
$('help-btn').addEventListener('click', () => $('help').showModal());
$('stats-btn').addEventListener('click', showResult);

// Clicking the dimmed backdrop closes a dialog.
document.querySelectorAll('dialog').forEach((d) => {
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
});

// ---------- feedback ----------

function toast(message) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  $('toasts').prepend(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 300);
  }, 1400);
}

function announce(message) {
  $('status').textContent = message;
}

// ---------- go ----------

buildKeyboard();
newGame();

// `?guesses=one,two` plays guesses instantly on load: a development aid for
// checking each scene state without typing.
const preset = new URLSearchParams(location.search).get('guesses');
if (preset) {
  for (const g of preset.toLowerCase().split(',').slice(0, MAX_GUESSES)) {
    if (state.over || state.guesses.includes(state.answer)) break;
    state.current = g;
    submit({ instant: true });
    busy = false;
  }
} else {
  try {
    if (!localStorage.getItem(HELP_KEY)) {
      $('help').showModal();
      localStorage.setItem(HELP_KEY, '1');
    }
  } catch { /* storage blocked: skip the first-visit help */ }
}

// Installable app: the service worker caches the game so it works offline.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => { /* still playable online */ });
}

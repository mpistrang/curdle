// Room persistence. Redis when REDIS_URL is set (rooms survive restarts and
// can be shared across instances); otherwise an in-memory Map for local dev.
// Both backends store JSON strings so they behave identically (no shared
// object references leaking between callers).

import Redis from 'ioredis';

const KEY_PREFIX = 'curdle:room:';
const DEFAULT_TTL_SECONDS = 24 * 60 * 60;

export function createStore({ redisUrl, ttlSeconds = DEFAULT_TTL_SECONDS, log = console } = {}) {
  const key = (code) => KEY_PREFIX + code;

  if (!redisUrl) {
    log.warn('REDIS_URL not set: rooms are kept in memory only');
    // Memory path mirrors Redis: JSON strings, expiry refreshed on every save.
    const rooms = new Map();
    const timers = new Map();
    return {
      async get(code) {
        const json = rooms.get(code);
        return json === undefined ? null : JSON.parse(json);
      },
      async save(room) {
        rooms.set(room.code, JSON.stringify(room));
        clearTimeout(timers.get(room.code));
        // unref so a pending expiry never keeps the process (or tests) alive.
        const timer = setTimeout(() => {
          rooms.delete(room.code);
          timers.delete(room.code);
        }, ttlSeconds * 1000);
        timer.unref();
        timers.set(room.code, timer);
      },
      async exists(code) {
        return rooms.has(code);
      },
      async close() {
        for (const timer of timers.values()) clearTimeout(timer);
        timers.clear();
      },
    };
  }

  // Fail fast: by default ioredis holds a command through 20 reconnects,
  // which can outlast the client's 15 s ack timeout.
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
  // Without a listener ioredis would throw on connection errors.
  redis.on('error', (err) => log.error('redis error:', err.message));

  // Redis trouble must not crash a game in progress: log and fall back.
  // Not for `get`, though: see below.
  const guarded = async (fallback, fn) => {
    try {
      return await fn();
    } catch (err) {
      log.error('redis error:', err.message);
      return fallback;
    }
  };

  return {
    // Throws on Redis trouble rather than returning null: null means "no such
    // room", which tells players a live game has ended. The server answers
    // server-error instead, and the client retries.
    async get(code) {
      const json = await redis.get(key(code));
      return json === null ? null : JSON.parse(json);
    },
    save: (room) =>
      guarded(undefined, async () => {
        await redis.set(key(room.code), JSON.stringify(room), 'EX', ttlSeconds);
      }),
    exists: (code) => guarded(false, async () => (await redis.exists(key(code))) === 1),
    close: () => guarded(undefined, async () => { await redis.quit(); }),
  };
}

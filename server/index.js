// Entry point: reads config from the environment and starts the collab server.

import { createStore } from './store.js';
import { createCollabServer } from './app.js';

const PORT = Number(process.env.PORT) || 3001;
// 7 days: kids pick a game back up across a week, not just a day.
const ROOM_TTL_SECONDS = Number(process.env.ROOM_TTL_SECONDS) || 604800;
const allowedOrigins = (
  process.env.ALLOWED_ORIGINS || 'http://localhost:5173,http://localhost:5199,http://127.0.0.1:5199'
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const store = createStore({ redisUrl: process.env.REDIS_URL, ttlSeconds: ROOM_TTL_SECONDS });
const app = createCollabServer({ store, allowedOrigins, log: console });

app.httpServer.listen(PORT, () => {
  console.log(`Curdle collab server listening on ${PORT}`);
});

async function shutdown() {
  await app.close();
  await store.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

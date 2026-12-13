// Express + Socket.IO wiring for collab mode. All game rules live in room.js;
// this file only does transport concerns: validating untrusted input, keeping
// loaded rooms in memory, broadcasting state, and saving to the store.

import { createServer } from 'node:http';
import express from 'express';
import { Server } from 'socket.io';
import { ANSWERS, VALID } from '../public/js/words.js';
import { pickAnswer } from '../public/js/game.js';
import { normalizeCode, pickCode } from './codes.js';
import * as rules from './room.js';

const RATE_LIMIT = 40;
const RATE_WINDOW_MS = 2000;
const MAX_ID_LENGTH = 64;

const silentLog = { info() {}, warn() {}, error() {} };

export function createCollabServer({ store, allowedOrigins, log = silentLog }) {
  const app = express();
  app.get('/api/ping', (req, res) => {
    const origin = req.headers.origin;
    if (origin && allowedOrigins.includes(origin)) res.set('Access-Control-Allow-Origin', origin);
    res.type('text/plain').send('pong');
  });

  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: allowedOrigins },
    // Tighter than the 25s/20s defaults so a silently dropped player shows as
    // away (and can be replaced) within ~20s.
    pingInterval: 10000,
    pingTimeout: 10000,
    // CORS headers only stop browsers reading responses; this actually refuses
    // the connection. Requests with no Origin (native clients) are let through.
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      callback(null, !origin || allowedOrigins.includes(origin));
    },
  });

  const rooms = new Map(); // code -> Room, the live copy
  const loading = new Map(); // code -> in-flight store.get promise
  const reserved = new Set(); // codes handed out but not yet in `rooms`

  // Memoising the in-flight load means two simultaneous joins on a cold room
  // end up holding the same object rather than two diverging copies.
  async function loadRoom(code) {
    const live = rooms.get(code);
    if (live) return live;
    if (!loading.has(code)) {
      const promise = store
        .get(code)
        .then((room) => {
          if (room && !rooms.has(code)) {
            // No socket is in a freshly loaded room yet. A crash skips the
            // disconnect handlers, so a stored `connected: true` would be stale
            // and hide "Take the turn" from whoever comes back first.
            for (const seat of room.seats) if (seat) seat.connected = false;
            rooms.set(code, room);
          }
          return rooms.get(code) ?? null;
        })
        .finally(() => loading.delete(code));
      loading.set(code, promise);
    }
    return loading.get(code);
  }

  // Never awaited by callers: a slow or down Redis must not delay gameplay.
  function save(room) {
    room.updatedAt = Date.now();
    store.save(room).catch((err) => log.error('save failed', err?.message));
  }

  function broadcast(room) {
    io.to(room.code).emit('state', rules.publicView(room));
  }

  // State change that persists: broadcast first, save second.
  function commit(room) {
    broadcast(room);
    save(room);
  }

  function isTaken(code) {
    return (async () => {
      if (reserved.has(code) || rooms.has(code)) return true;
      if (await store.exists(code)) return true;
      // Re-check after the await: another create may have reserved it meanwhile.
      if (reserved.has(code) || rooms.has(code)) return true;
      reserved.add(code);
      return false;
    })();
  }

  // Another live socket of the same player (second tab, or a reconnect that
  // beat the old socket's disconnect) keeps the seat marked connected.
  function hasOtherLiveSocket(code, playerId, exceptId) {
    for (const id of io.sockets.adapter.rooms.get(code) ?? []) {
      if (id === exceptId) continue;
      if (io.sockets.sockets.get(id)?.data.playerId === playerId) return true;
    }
    return false;
  }

  const validPlayerId = (id) => typeof id === 'string' && id.length > 0 && id.length <= MAX_ID_LENGTH;

  io.on('connection', (socket) => {
    let windowStart = 0;
    let count = 0;

    // Wraps every handler: rate limit, payload/ack sanitising, crash guard.
    // The handler gets a plain object payload and always-safe `reply`.
    function on(event, handler) {
      socket.on(event, async (...args) => {
        const ack = typeof args[args.length - 1] === 'function' ? args.pop() : null;
        const reply = (res) => {
          if (ack) ack(res);
        };
        const now = Date.now();
        if (now - windowStart > RATE_WINDOW_MS) {
          windowStart = now;
          count = 0;
        }
        if (++count > RATE_LIMIT) return reply({ error: 'slow-down' });

        const payload = args[0] && typeof args[0] === 'object' ? args[0] : {};
        try {
          await handler(payload, reply);
        } catch (err) {
          log.error(`${event} failed`, err?.message);
          reply({ error: 'server-error' });
        }
      });
    }

    // Seat always comes from socket.data, never the payload.
    function inRoom(reply) {
      const { code, seat } = socket.data;
      const room = code ? rooms.get(code) : undefined;
      if (!room || seat === undefined) {
        reply({ error: 'not-in-room' });
        return null;
      }
      // A second tab's `leave` can free the seat and let someone else take it;
      // this socket must not keep acting as the new holder.
      if (!holdsSeat(room, seat)) {
        socket.leave(code);
        socket.data = {};
        reply({ error: 'not-in-room' });
        return null;
      }
      return { room, seat };
    }

    const holdsSeat = (room, seat) => room.seats[seat]?.playerId === socket.data.playerId;

    function seatSocket(room, seat, playerId) {
      socket.data = { code: room.code, playerId, seat };
      socket.join(room.code);
    }

    on('create', async ({ playerId, name }, reply) => {
      const clean = rules.cleanName(name);
      if (!clean) return reply({ error: 'bad-name' });
      if (!validPlayerId(playerId)) return reply({ error: 'bad-player' });
      if (socket.data.code) return reply({ error: 'already-in-room' });

      const code = await pickCode(isTaken);
      // Dropped while waiting: seating now would leave a ghost marked connected.
      if (socket.disconnected) {
        reserved.delete(code);
        return;
      }
      const room = rules.createRoom(code, pickAnswer(ANSWERS), Date.now());
      rooms.set(code, room);
      reserved.delete(code);
      const { seat } = rules.join(room, playerId, clean);
      seatSocket(room, seat, playerId);
      reply({ ok: true, code, seat, view: rules.publicView(room) });
      save(room);
    });

    on('join', async ({ code: rawCode, playerId, name }, reply) => {
      const code = normalizeCode(rawCode);
      if (!code) return reply({ error: 'bad-code' });
      const clean = rules.cleanName(name);
      if (!clean) return reply({ error: 'bad-name' });
      if (!validPlayerId(playerId)) return reply({ error: 'bad-player' });
      // Re-joining the room this socket is already in is a retry whose first
      // ack was lost (client timeout): answer it again rather than refusing,
      // or the client's rejoin would loop on already-in-room.
      const again = socket.data.code === code && socket.data.playerId === playerId;
      if (socket.data.code && !again) return reply({ error: 'already-in-room' });

      const room = await loadRoom(code);
      if (socket.disconnected) return; // same ghost-seat guard as create
      if (!room) return reply({ error: 'no-such-room' });
      const result = rules.join(room, playerId, clean);
      if (result.error) return reply({ error: result.error });
      seatSocket(room, result.seat, playerId);
      broadcast(room);
      reply({ ok: true, code, seat: result.seat, view: rules.publicView(room) });
      save(room);
    });

    // The simple room actions share one shape: run a rule, then commit or error.
    function action(event, run, { persist = true } = {}) {
      on(event, (payload, reply) => {
        const ctx = inRoom(reply);
        if (!ctx) return;
        const err = run(ctx.room, ctx.seat, payload);
        if (err) return reply({ error: err });
        if (persist) commit(ctx.room);
        else broadcast(ctx.room);
        reply({ ok: true });
      });
    }

    // `type` fires per keystroke: broadcast only, no save.
    action('type', (room, seat, p) => rules.type(room, seat, p.current), { persist: false });
    action('guess', (room, seat, p) => rules.guess(room, seat, p.word, VALID));
    // `key` is the free-mode per-keystroke event: broadcast only, like `type`.
    action('key', (room, seat, p) => rules.key(room, seat, p.k), { persist: false });
    action('mode', (room, seat, p) => rules.setMode(room, seat, p.mode));
    // `to` is passed through untouched; the rules reject anything but a seat here.
    action('pass', (room, seat, p) => rules.pass(room, seat, p.to));
    action('take', (room, seat) => rules.takeTurn(room, seat));
    action('new-word', (room, seat) => rules.newWord(room, seat, pickAnswer(ANSWERS)));
    action('rename', (room, seat, p) => {
      const clean = rules.cleanName(p.name);
      return clean ? rules.rename(room, seat, clean) : 'bad-name';
    });

    on('leave', (_payload, reply) => {
      const ctx = inRoom(reply);
      if (!ctx) return;
      const { room, seat } = ctx;
      rules.leave(room, seat);
      socket.leave(room.code);
      socket.data = {};
      commit(room);
      reply({ ok: true });
    });

    socket.on('disconnect', () => {
      const { code, seat, playerId } = socket.data;
      const room = code ? rooms.get(code) : undefined;
      if (!room || seat === undefined) return;
      if (!holdsSeat(room, seat)) return; // stale: seat now belongs to someone else
      if (hasOtherLiveSocket(code, playerId, socket.id)) return;
      rules.setConnected(room, seat, false);
      commit(room);
    });
  });

  return {
    httpServer,
    io,
    // io.close() also closes the underlying http server.
    close: () => new Promise((resolve) => io.close(() => resolve())),
  };
}

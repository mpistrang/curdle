# Collab play modes: design

Date: 2026-12-12. Status: approved by the user in conversation ("go for it").
Builds on `2026-12-12-collab-mode-design.md` (live since PR #1).

## Intent

After trying collab mode, the user expected the turn to pass after each guess,
and asked for a second way to play where both people control the letters at
once. Same audience: a kid and grandparents on a call, for fun.

## Decided with the user

- **Two modes, switchable any time from the room bar:** "Take turns" and
  "Free for all". Either player can flip it; both screens switch together.
- **Take turns** (default for new rooms): the turn **passes automatically after
  each accepted guess**.
- **Free for all:** both keyboards edit the same row; either player can press
  Enter. Simultaneous typing is combined in arrival order (a jumble on a call
  is fine), not last-write-wins.

## My calls (stated to the user, not objected to)

- Pass button stays in Take turns, so a stuck player can hand over without guessing.
- Auto-pass only when the other seat is occupied **and connected**; otherwise the
  turn stays with the guesser. A rejected word ("Not in the word list") doesn't
  pass. "Take the turn" still covers a turn stuck with an away player.
- No auto-pass when the guess ends the game.
- Switching to Take turns gives the turn to whoever switched.
- The other player gets a short note: "<name> switched to Free for all" /
  "…to Take turns".
- Free for all banner: "Playing together"; Pass and Take hidden.

## Non-goals

Showing who typed which letter; typing locks; more than two players; persisting
mode beyond the room (rooms are in memory anyway).

## Approach

- Room gains `mode: 'turns' | 'free'` and `modeBy: seat | null`.
- **Per-key operations** for Free for all: a new `key` event carries one letter or
  Backspace; the server applies keys to `room.current` in arrival order and
  broadcasts. (Full-string `type` would lose one player's letters when both
  type.) Take turns keeps today's `type` path unchanged to avoid regressions.
- Free-for-all Enter submits the **server's** `room.current`, so both players
  always guess exactly the row everyone sees. The client waits for its own
  in-flight keys to be acknowledged before sending Enter.
- Each client shows its own keys instantly and adopts the server's row once
  none of its keys are in flight.

Rejected: last-write-wins full row (a kid's letters silently vanish); a typing
lock (adds UI and waiting, not what the user asked for).

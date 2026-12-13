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

## Additions (user, same day)

- **Up to 4 players per room** (user: "4 is the max"). A fifth sees "This game
  is full." Seats fill in order; a newcomer may take an away player's seat as
  before.
- **Passing with more than two** (user: "if there is 2 people auto pass, if
  there are more, then make it a button for who to pass to"):
  - Exactly two players here (connected): after an accepted guess the turn
    passes automatically to the other, as before.
  - Three or four here: no auto-pass. The turn holder sees one button per other
    player who is here ("Pass to Gran", "Pass to Grandpa") and chooses.
  - Away players are never passed to. Nobody else here → the turn stays.
- **Take the turn any time** (user asked for a "take back" button): in Take
  turns, whenever it isn't your turn, "Take the turn" is shown and works even
  if the holder is here. Not shown in Free for all.
- **Make leaving visible and quick** (user bug report: the first player's page
  barely changed when the other closed their browser — measured ~10-12 s on
  desktop, only a grey dot, and "Pass to Gran" still offered):
  - Notes: "<name> joined", "<name> left", "<name> is back".
  - Never offer or auto-pass to an away player.
  - Closing the tab/page hangs up at once (`pagehide`), instead of waiting for
    the server's check-in.
  - Server checks in more often (Socket.IO `pingInterval` 10 s, `pingTimeout`
    10 s) so a phone that drops silently is noticed in about 10-20 s.

## Simplify the room screen (user, 2026-12-13)

The user tried it locally: "I fear this is too complicated … the number of
buttons", and "the glass has to stay, that's the whole point of the game".

- **On screen in a room:** one line with the room code and player names
  (here/away dots, "(you)"), one banner, then the glass, board and keyboard as
  in solo play. **The glass is always visible** at a readable size.
- **No pass/take buttons.** Tap a name instead:
  - My turn: tap another player's name to pass to them (only players who are
    here). Banner: "Your turn! Tap a name to pass". With 2 here, the turn still
    passes automatically after each accepted guess.
  - Someone else's turn: tap your own name to take the turn. Banner:
    "<name>'s turn — tap your name to take over".
  - Names are real buttons (big enough to tap, at least 40px high), so this
    also works with a keyboard and screen readers.
- **While alone:** banner "Waiting for someone to join…" with a Share button
  inside it (the only moment Share is needed on screen).
- **Everything else moves into the people-icon menu** (the existing Play
  together sheet's "room" step): Share, Take turns / Free for all, Change name,
  Leave. Mode-change notes still appear as toasts.
- Replaces the abandoned "Pass to…" pop-up idea.

## Dismissible name tip (user, 2026-12-13)

User: "I like the tap-your-name thing. Can we make this a tool tip that shows by
default but can then be dismissed."

- Banner text goes back to short: "Your turn!", "<name>'s turn",
  "Playing together", "Waiting for someone to join…".
- A small tip bubble pointing at the names line, shown by default in Take turns
  when someone else is here: on my turn "Tap a name to pass the turn."; on
  someone else's turn "Tap your name to take the turn back."
- An × (≥40px tap target, labelled "Hide tip") dismisses it; remembered in
  localStorage (`curdle-name-tip-dismissed`) so it never returns on that device.
  One dismissal hides both variants. Not shown in Free for all or while alone.
- Must not hide the glass, overlap the board, or make 375×667 scroll.

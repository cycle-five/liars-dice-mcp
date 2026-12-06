# CLI client — design

## Intent

A human needs a way to sit in a seat. The players are talking to each other in
chat or voice while they play, so they know when the other has moved; the
client only has to let one person see their hand and make moves.

## Goals

- `npm run play new [options]` creates a game, prints the `game_id` to share,
  and opens a prompt as p1.
- `npm run play join <game_id>` takes the other seat and opens a prompt as p2.
- The session remembers `game_id` and token, so the player never pastes them.
- Prompt commands: `check`, `bid <count> <face>`, `lie`, `help`, `quit`.
- `check` shows: your dice, bid history, dice counts, whose turn it is, and the
  last round's reveal if there is one.
- After the player's own move, print the result and return to the prompt.
- Server errors (not your turn, illegal bid, unknown game) are printed as one
  line and the session continues.
- `LIARS_DICE_URL` overrides the server; default is the deployed worker,
  `https://liars-dice-mcp.lothrop.workers.dev/mcp`.

## Non-goals

- No polling, timers, or waiting on the opponent. The player runs `check`.
- No resuming a session after `quit`.
- No colours, TUI, or bot player.

## Anti-goals

- The client must never show opponent dice outside a `call_lie` reveal. It
  can't anyway (the server never sends them); it must not, say, cache a reveal
  and present it as current.

## Constraints

- No new runtime dependencies. Node >= 24 runs the TypeScript directly.
- The server is stateless JSON-RPC over HTTP POST; no MCP client library.

## Approaches

1. **Interactive session, explicit `check`** (chosen). Token is held in memory;
   moves are short to type. Nothing happens unless the player asks.
2. Interactive session with background polling. Rejected by the user: the
   players are already in contact, so polling is noise.
3. One-shot shell subcommands. Rejected: the player would paste the game id
   and token on every move, or the client would need a state file.

## The how

- `cli/lib.ts` — everything testable without a network or a terminal: command
  parsing, the JSON-RPC tool call (fetch injected), and text formatting.
- `cli/play.ts` — argument handling and the readline prompt.
- Tests use Node's built-in runner (`node --test`).

## Left to the builder

Exact wording of output lines, beyond what the plan's tests pin.

# liars-dice-mcp

Liar's dice as a Model Context Protocol server on Cloudflare Workers. Two seats, one game ID, any mix of clients: two AIs, an AI and a human, an AI and a dumb algorithm. Whoever holds the game ID joins the other seat.

## The invariant

**Every tool returns the caller's own dice and the opponent's *count*, never the opponent's faces.** Faces are revealed exactly once — in `call_lie`'s resolution — and then re-rolled. Break this and the game is dead: the bluff is only real if the information asymmetry is real.

## Rules (all parameterized)

- 5 dice each by default (`dice_count`), re-rolled every round
- Bids are count + face across **all** dice on the table; raise = more of a face, or same count of a higher face
- `call_lie` resolves: table holds the bid → caller loses a die; doesn't → bidder loses a die
- Zero dice = elimination; last player standing wins
- First bidder: `alternate` (default), `random`, `challenger`, `loser_leads`, `winner_leads`
- Wilds: optional wild face (`wilds`), counted toward any bid

## Tools

| tool | args | returns |
|---|---|---|
| `new_game` | `dice_count?`, `first_bid_rule?`, `wilds?`, `starting_player?` | `game_id`, your token, rules |
| `join_game` | `game_id` | your token, your dice, round-1 board |
| `my_hand` | `game_id`, `token` | your dice + public board |
| `bid` | `game_id`, `token`, `count`, `face` | ok + public board |
| `call_lie` | `game_id`, `token` | reveal, loser, next round state |
| `game_state` | `game_id`, `token` | public board + your dice |

Identity is a per-game token issued by `new_game` / `join_game`. The Durable Object checks the token and serves only that seat's hand. There is no tool that returns the opponent's dice — not "denied", absent.

## Architecture

```
src/game.ts    pure game logic — no IO, unit-testable anywhere
src/do.ts      GameDO: one Durable Object per game, the source of truth
src/worker.ts  stateless MCP server (agents createMcpHandler) wiring tools to the DO
cli/lib.ts     terminal client logic: arg/command parsing, MCP calls, formatting
cli/play.ts    terminal client: the interactive prompt (plain Node, not in the Worker)
```

## Deploy

```sh
npm install
npx wrangler deploy
```

Point any MCP client at `https://<your-worker>.workers.dev/mcp`.

## Play from a terminal

Play one seat from a terminal (Node 24+, no build step):

```sh
npm run play new -- [--dice N] [--first RULE] [--wilds FACE] [--start p1|p2|random]
npm run play join <game_id>
```

`new` creates a game and prints its id; give the id to your opponent, who runs `join`. At the `>` prompt:

- `bid <count> <face>` (or just `3 5`) places a bid
- `lie` calls the opponent a liar
- `check` shows the current game state
- `help`, `quit`

The `--` before the options is required, or npm swallows them. `quit` is permanent: there is no way to rejoin the seat.

The client talks to `https://liars-dice-mcp.lothrop.workers.dev/mcp` by default; set `LIARS_DICE_URL` to point at another server (e.g. `wrangler dev`).

There is no polling: run `check` when your opponent says they've moved.

# Roadmap

Non-blocking notes from the v1 review (2026-12-05). Transmute to issues freely.

## 1. Multiplayer (3+ players)

Two-player is a duel; three-plus is a table. Changes:

- `join_game` callable up to `max_players` (new config field, default 2).
- Turn order becomes a ring; `game_state` returns every opponent's die count.
- Call resolution: caller vs. bidder only, others are witnesses — but note a
  caller loses a die even when the bid is *true* if a third player held the
  faces. Check the classic rule choice here before implementing.
- Strategy math scales with total dice on the table, not opponent count.
  "Three 4s" at a 20-dice table is a low bid.

The per-seat token model and the info boundary survive untouched — the DO
just holds N hands.

## 2. Game history

`game_history(game_id, player_token)` tool returning the round-by-round log:
bids, calls, dice reveals, who lost a die, final result. The DO already
tracks all of it; expose it. Respect the invariant: reveals include faces
only *after* the round they were revealed in.

## 3. Smaller notes from the PR review

- Typed RPC stubs for DO calls (replace the untyped shim).
- Verify the SSE mount against real client behavior.
- Pin-check dependencies against current SDK versions.
- Confirm `challenger` first-bidder semantics (caller leads next round?)

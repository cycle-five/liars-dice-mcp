// GameDO — one Durable Object per game session. Source of truth for all dice.
//
// THE INVARIANT: every method that returns dice returns ONLY the caller's
// own hand. Opponent faces are returned exclusively in `applyCall`'s reveal,
// once, at resolution. Token checks are the enforcement point.

import { DurableObject } from "cloudflare:workers";
import {
  GameConfig, GameState, PlayerState, RoundResult, Bid,
  validateConfig, rollDice, isLegalBid, resolveCall,
  initialFirstBidder, nextFirstBidder,
} from "./game";

const OTHER = { p1: "p2", p2: "p1" } as const;
type Side = keyof typeof OTHER;

interface Stored {
  config: GameConfig;
  phase: GameState["phase"];
  round: number;
  players: Record<Side, PlayerState>;
  bids: Bid[];
  turn: Side | null;
  first_bidder: Side | null;
  last_result: RoundResult | null;
  winner: Side | null;
}

function tok(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Public view of the board: no hands, ever. */
function publicView(s: Stored) {
  return {
    phase: s.phase,
    round: s.round,
    dice_counts: { p1: s.players.p1.dice_left, p2: s.players.p2.dice_left },
    bids: s.bids.map((b) => ({ player: b.player, count: b.count, face: b.face })),
    turn: s.turn,
    last_result: s.last_result,
    winner: s.winner,
    rules: s.config,
  };
}

export class GameDO extends DurableObject {
  async newGame(cfgJson: string): Promise<string> {
    const config = validateConfig(JSON.parse(cfgJson));
    const s: Stored = {
      config,
      phase: "awaiting_join",
      round: 1,
      players: {
        p1: { token: tok(), dice_left: config.dice_count, dice: [] },
        p2: { token: tok(), dice_left: config.dice_count, dice: [] },
      },
      bids: [],
      turn: null,
      first_bidder: null,
      last_result: null,
      winner: null,
    };
    await this.ctx.storage.put("state", s);
    return JSON.stringify({
      game_id: this.ctx.id.toString(),
      player: "p1",
      token: s.players.p1.token,
    });
  }

  async joinGame(): Promise<string> {
    const s = await this.load();
    if (s.phase !== "awaiting_join") throw new Error("game already joined");
    s.players.p2.dice = rollDice(s.players.p2.dice_left);
    // round 1 roll for p1 happens at start of round; roll both now for round 1
    s.players.p1.dice = rollDice(s.players.p1.dice_left);
    s.first_bidder = initialFirstBidder(s.config);
    s.turn = s.first_bidder;
    s.phase = "bidding";
    await this.save(s);
    const side: Side = "p2";
    return JSON.stringify({
      game_id: this.ctx.id.toString(),
      player: side,
      token: s.players[side].token,
      your_dice: s.players[side].dice,
      opponent_dice_count: s.players.p1.dice_left,
      round: s.round,
      first_bidder: s.first_bidder,
      rules: s.config,
    });
  }

  /** Caller's own dice + public board. Called at round start or any time. */
  async myHand(token: string): Promise<string> {
    const s = await this.load();
    const side = this.sideOf(s, token);
    const out: Record<string, unknown> = {
      player: side,
      your_dice: s.players[side].dice,
      ...publicView(s),
    };
    return JSON.stringify(out);
  }

  async bid(token: string, count: number, face: number): Promise<string> {
    const s = await this.load();
    const side = this.sideOf(s, token);
    if (s.phase !== "bidding") throw new Error(`game is ${s.phase}, not accepting bids`);
    if (s.turn !== side) throw new Error("not your turn");
    const totalDice = s.players.p1.dice_left + s.players.p2.dice_left;
    const prev = s.bids.length ? s.bids[s.bids.length - 1] : null;
    const err = isLegalBid({ count, face }, prev, totalDice);
    if (err) throw new Error(err);
    s.bids.push({ player: side, count, face });
    s.turn = OTHER[side];
    await this.save(s);
    return JSON.stringify({ ok: true, ...publicView(s) });
  }

  /** Resolve a liar call. Reveals BOTH hands once, then re-rolls for the next round. */
  async callLie(token: string): Promise<string> {
    const s = await this.load();
    const side = this.sideOf(s, token);
    if (s.phase !== "bidding") throw new Error(`game is ${s.phase}, nothing to call`);
    if (s.turn !== side) throw new Error("not your turn");
    const result = resolveCall(s as unknown as GameState, side);

    // apply the die loss
    s.players[result.loser].dice_left -= 1;
    s.last_result = result;

    // game over?
    if (s.players.p1.dice_left === 0 || s.players.p2.dice_left === 0) {
      s.winner = s.players.p1.dice_left === 0 ? "p2" : "p1";
      s.phase = "game_over";
      s.turn = null;
      await this.save(s);
      return JSON.stringify({
        result,
        reveal: result.reveal,
        your_dice: s.players[side].dice,
        game_over: true,
        winner: s.winner,
        dice_counts: { p1: s.players.p1.dice_left, p2: s.players.p2.dice_left },
      });
    }

    // next round: re-roll, pick first bidder, phase back to bidding
    s.round += 1;
    s.players.p1.dice = rollDice(s.players.p1.dice_left);
    s.players.p2.dice = rollDice(s.players.p2.dice_left);
    s.first_bidder = nextFirstBidder(s.config.first_bid_rule, s.round, s.first_bidder, result.loser);
    s.bids = [];
    s.turn = s.first_bidder;
    s.phase = "bidding";
    await this.save(s);
    return JSON.stringify({
      result,
      reveal: result.reveal,          // the one legal reveal
      your_new_dice: s.players[side].dice,
      opponent_dice_count: s.players[OTHER[side]].dice_left,
      round: s.round,
      first_bidder: s.first_bidder,
      your_dice: s.players[side].dice,
    });
  }

  async state(token: string): Promise<string> {
    const s = await this.load();
    const side = this.sideOf(s, token);
    return JSON.stringify({ player: side, your_dice: s.players[side].dice, ...publicView(s) });
  }

  // ---- internals ----

  private sideOf(s: Stored, token: string): Side {
    if (s.players.p1.token === token) return "p1";
    if (s.players.p2.token === token) return "p2";
    throw new Error("unknown player token");
  }

  private async load(): Promise<Stored> {
    const s = await this.ctx.storage.get<Stored>("state");
    if (!s) throw new Error("no game in this DO — call newGame first");
    return s;
  }

  private async save(s: Stored) {
    await this.ctx.storage.put("state", s);
  }
}

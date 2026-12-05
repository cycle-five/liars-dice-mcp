// Pure game logic for liar's dice. No DOM, no DO, no IO — testable anywhere.
//
// THE INVARIANT: a player's own dice are visible to that player only.
// Functions here receive hands explicitly; callers (the DO) enforce the
// boundary. Nothing in this file ever reads a hand it wasn't handed.

export type FirstBidRule =
  | "challenger"   // whoever called liar last round leads (round 1: random)
  | "random"       // fresh random each round
  | "alternate"    // strict alternation from round 1
  | "loser_leads"  // loser of previous round leads
  | "winner_leads"; // winner of previous round leads

export interface GameConfig {
  dice_count: number;          // starting dice per player
  first_bid_rule: FirstBidRule;
  wilds: number | null;        // face value that is wild, or null
  starting_player: "p1" | "p2" | "random";
}

export const DEFAULT_CONFIG: GameConfig = {
  dice_count: 5,
  first_bid_rule: "alternate",
  wilds: null,
  starting_player: "random",
};

export interface Bid {
  player: "p1" | "p2";
  count: number;
  face: number; // 1..6
}

export type Phase = "awaiting_join" | "bidding" | "round_over" | "game_over";

export interface PlayerState {
  token: string;     // secret; proves identity to the DO
  dice_left: number;
  dice: number[];    // current roll, length === dice_left
}

export interface GameState {
  config: GameConfig;
  phase: Phase;
  round: number;               // 1-based
  players: { p1: PlayerState; p2: PlayerState };
  bids: Bid[];
  turn: "p1" | "p2" | null;    // whose move during bidding
  first_bidder: "p1" | "p2" | null; // for this round
  last_result: RoundResult | null;
  winner: "p1" | "p2" | null;
}

export interface RoundResult {
  called_by: "p1" | "p2";
  bid: Bid;
  reveal: { p1: number[]; p2: number[] };
  matched: number;             // actual count of bid.face incl. wilds
  loser: "p1" | "p2";          // who lost a die
  reason: string;
}

const TOTAL_DIE_FACES = 6;

export function validateConfig(c: Partial<GameConfig>): GameConfig {
  const out = { ...DEFAULT_CONFIG, ...c };
  if (!Number.isInteger(out.dice_count) || out.dice_count < 1 || out.dice_count > 20)
    throw new Error("dice_count must be an integer 1..20");
  if (!(out.first_bid_rule in { challenger: 1, random: 1, alternate: 1, loser_leads: 1, winner_leads: 1 }))
    throw new Error(`unknown first_bid_rule: ${out.first_bid_rule}`);
  if (out.wilds !== null && !(Number.isInteger(out.wilds) && out.wilds >= 1 && out.wilds <= 6))
    throw new Error("wilds must be 1..6 or null");
  if (!(out.starting_player in { p1: 1, p2: 1, random: 1 }))
    throw new Error(`unknown starting_player: ${out.starting_player}`);
  return out as GameConfig;
}

/** Random independent die, 1..6. */
export function rollDie(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return (buf[0]! % 6) + 1;
}

export function rollDice(n: number): number[] {
  return Array.from({ length: n }, () => rollDie());
}

/** True count of `face` in a reveal, counting wilds if configured. */
export function countFace(reveal: number[], face: number, wilds: number | null): number {
  let n = 0;
  for (const d of reveal) if (d === face || (wilds !== null && d === wilds)) n++;
  return n;
}

/**
 * Legality of raising with `next` over `prev` (or opening if prev is null).
 * Raise = higher count, or equal count and higher face. Opening: any count
 * 1..totalDice, face 1..6.
 */
export function isLegalBid(next: Pick<Bid, "count" | "face">, prev: Bid | null, totalDice: number): string | null {
  if (!Number.isInteger(next.count) || next.count < 1) return "count must be a positive integer";
  if (!Number.isInteger(next.face) || next.face < 1 || next.face > TOTAL_DIE_FACES) return "face must be 1..6";
  if (next.count > totalDice) return `count ${next.count} exceeds total dice on table (${totalDice})`;
  if (prev === null) return null;
  if (next.count > prev.count) return null;
  if (next.count === prev.count && next.face > prev.face) return null;
  return `must raise: more of a face, or same count of a higher face (previous bid was ${prev.count} x ${prev.face})`;
}

/** Whose turn to lead the round AFTER round `round` has resolved, given rule + outcome. */
export function nextFirstBidder(
  rule: FirstBidRule,
  round: number,
  prevFirst: "p1" | "p2" | null,
  loser: "p1" | "p2" | null,
): "p1" | "p2" {
  switch (rule) {
    case "random":
      return Math.random() < 0.5 ? "p1" : "p2";
    case "alternate": {
      // round 1's first bidder was decided at game start; alternate from there.
      const base = prevFirst ?? "p1";
      return round % 2 === 1 ? base : base === "p1" ? "p2" : "p1";
    }
    case "challenger":
      return loser === "p1" ? "p2" : "p1"; // the caller led the chase; keep rhythm: other player leads
    case "loser_leads":
      return loser ?? "p1";
    case "winner_leads":
      return loser === "p1" ? "p2" : "p1";
  }
}

/** Initial first bidder for round 1. */
export function initialFirstBidder(config: GameConfig): "p1" | "p2" {
  if (config.starting_player === "random") return Math.random() < 0.5 ? "p1" : "p2";
  return config.starting_player;
}

/** Resolve a call. Mutates nothing — returns the result and the new dice_left values. */
export function resolveCall(state: GameState, caller: "p1" | "p2"): RoundResult {
  if (state.bids.length === 0) throw new Error("nothing to call: no bid on the table");
  const bid = state.bids[state.bids.length - 1];
  const bidder = bid.player;
  if (caller === bidder) throw new Error("you cannot call liar on your own bid");

  const reveal = { p1: state.players.p1.dice, p2: state.players.p2.dice };
  const all = [...reveal.p1, ...reveal.p2];
  const matched = countFace(all, bid.face, state.config.wilds);
  const bidMet = matched >= bid.count;
  const loser: "p1" | "p2" = bidMet ? caller : bidder;

  const wildNote = state.config.wilds !== null ? ` (wilds: ${state.config.wilds}s)` : "";
  const reason = bidMet
    ? `the table held ${matched} x ${bid.face}${wildNote} — bid met, caller loses a die`
    : `the table held only ${matched} x ${bid.face}${wildNote} — bid was a lie, bidder loses a die`;

  return { called_by: caller, bid, reveal, matched, loser, reason };
}

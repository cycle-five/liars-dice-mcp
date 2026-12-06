export const DEFAULT_URL = "https://liars-dice-mcp.lothrop.workers.dev/mcp";

export type Side = "p1" | "p2";
export type Bid = { player: Side; count: number; face: number };
export type RoundResult = {
  called_by: Side; bid: Bid; reveal: Record<Side, number[]>;
  matched: number; loser: Side; reason: string;
};
export type Rules = { dice_count: number; first_bid_rule: string; wilds: number | null; starting_player: string };
export type Board = {
  phase: "awaiting_join" | "bidding" | "game_over"; round: number;
  dice_counts: Record<Side, number>; bids: Bid[]; turn: Side | null;
  last_result: RoundResult | null; winner: Side | null; rules: Rules;
};
export type NewGame = { game_id: string; player: "p1"; token: string };
export type Joined = {
  game_id: string; player: "p2"; token: string; your_dice: number[];
  opponent_dice_count: number; round: number; first_bidder: Side; rules: Rules;
};
export type State = Board & { player: Side; your_dice: number[] };
export type BidOk = Board & { ok: true };
export type Called =
  | { result: RoundResult; reveal: Record<Side, number[]>; your_dice: number[];
      opponent_dice_count: number; round: number; first_bidder: Side }
  | { result: RoundResult; reveal: Record<Side, number[]>; your_dice: number[];
      game_over: true; winner: Side; dice_counts: Record<Side, number> };

export type Command =
  | { kind: "check" } | { kind: "lie" } | { kind: "help" } | { kind: "quit" }
  | { kind: "bid"; count: number; face: number }
  | { kind: "empty" }
  | { kind: "invalid"; message: string };

const BID_USAGE = "usage: bid <count> <face>  (count >= 1, face 1-6)";

export function parseCommand(line: string): Command {
  const words = line.trim().toLowerCase().split(/\s+/).filter((w) => w !== "");
  if (words.length === 0) return { kind: "empty" };
  const [head, ...rest] = words;
  if (words.length === 1) {
    if (head === "check" || head === "c") return { kind: "check" };
    if (head === "lie" || head === "liar" || head === "l") return { kind: "lie" };
    if (head === "help" || head === "?") return { kind: "help" };
    if (head === "quit" || head === "exit" || head === "q") return { kind: "quit" };
  }
  const isBidWord = head === "bid" || head === "b";
  const numbers = isBidWord ? rest : /^\d/.test(head) ? words : null;
  if (numbers === null) return { kind: "invalid", message: `unknown command "${head}" (type help)` };
  if (numbers.length !== 2 || !numbers.every((n) => /^\d+$/.test(n))) {
    return { kind: "invalid", message: BID_USAGE };
  }
  const count = Number(numbers[0]);
  const face = Number(numbers[1]);
  if (count < 1 || face < 1 || face > 6) return { kind: "invalid", message: BID_USAGE };
  return { kind: "bid", count, face };
}

export async function callTool<T>(
  url: string, name: string, args: object, fetchFn: typeof fetch = fetch,
): Promise<T> {
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    const err = e as { message?: string; cause?: { message?: string } };
    throw new Error(`network error: ${err.cause?.message ?? err.message ?? "request failed"}`);
  }
  let body: string;
  try {
    body = await res.text();
  } catch (e) {
    const err = e as { message?: string };
    throw new Error(`network error: ${err.message ?? "request failed"}`);
  }
  const dataLines = body.split("\n").filter((l) => l.startsWith("data:"));
  const raw = dataLines.length > 0 ? dataLines[dataLines.length - 1].slice(5).trim() : body;
  type Rpc = {
    result?: { content?: { type: string; text: string }[]; isError?: boolean };
    error?: { message?: string };
  };
  let rpc: Rpc;
  try {
    rpc = JSON.parse(raw) as Rpc;
  } catch {
    throw new Error(`unexpected response (HTTP ${res.status})`);
  }
  if (typeof rpc !== "object" || rpc === null) throw new Error(`unexpected response (HTTP ${res.status})`);
  if (rpc.error) throw new Error(rpc.error.message ?? "request failed");
  const text = rpc.result?.content?.[0]?.text;
  if (text === undefined) throw new Error(`empty response (HTTP ${res.status})`);
  if (rpc.result?.isError) throw new Error(text);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`unexpected tool output (HTTP ${res.status})`);
  }
}

export type Start =
  | { kind: "new"; config: { dice_count?: number; first_bid_rule?: string; wilds?: number | null; starting_player?: string } }
  | { kind: "join"; gameId: string }
  | { kind: "usage"; message: string };

export const USAGE = [
  "usage:",
  "  npm run play new -- [--dice N] [--first RULE] [--wilds FACE] [--start p1|p2|random]",
  "  npm run play join <game_id>",
  '(the "--" before the options is required, or npm swallows them)',
].join("\n");

export function parseArgs(argv: string[]): Start {
  const usage = (message: string): Start => ({ kind: "usage", message });
  const [cmd, ...rest] = argv;
  if (cmd === "join") {
    return rest.length === 1 ? { kind: "join", gameId: rest[0] } : usage("join needs exactly one game id");
  }
  if (cmd !== "new") return usage(cmd === undefined ? "missing command" : `unknown command "${cmd}"`);
  const config: Extract<Start, { kind: "new" }>["config"] = {};
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    if (!["--dice", "--first", "--wilds", "--start"].includes(flag)) {
      return usage(flag.startsWith("--") ? `unknown option "${flag}"` : `unexpected argument "${flag}"`);
    }
    const value = rest[i + 1];
    if (value === undefined) return usage(`${flag} needs a value`);
    if (flag === "--dice" || flag === "--wilds") {
      if (!/^\d+$/.test(value)) return usage(`${flag} needs an integer`);
      if (flag === "--dice") config.dice_count = Number(value);
      else config.wilds = Number(value);
    } else if (flag === "--first") config.first_bid_rule = value;
    else config.starting_player = value;
  }
  return { kind: "new", config };
}

const dice = (d: number[]) => d.join(" ");
const bidStr = (b: Bid) => `${b.count}×${b.face}`;
const other = (s: Side): Side => (s === "p1" ? "p2" : "p1");

export const HELP = [
  "bid <count> <face>   place a bid, e.g. bid 3 5 (also: 3 5)",
  "lie                  call the opponent a liar",
  "check                show the current game state",
  "help                 show this help",
  "quit                 leave the game (permanent: there is no way to rejoin the seat)",
].join("\n");

const diceN = (n: number) => `${n} ${n === 1 ? "die" : "dice"}`;
const QUIT_HINT = "Type quit to leave.";

export function formatRules(r: Rules): string {
  const wilds = r.wilds === null ? "no wilds" : `${r.wilds}s wild`;
  return `Rules: ${diceN(r.dice_count)} each, ${wilds}, leader: ${r.first_bid_rule}`;
}

function formatReveal(r: RoundResult, me: Side, previous: boolean): string {
  const youCalled = r.called_by === me ? "You" : r.called_by;
  const own = previous ? "You had" : "Your hand";
  const theirs = previous ? `${other(me)} had` : `${other(me)} hand`;
  return [
    ...(previous ? ["Last round:"] : []),
    `${youCalled} called on ${bidStr(r.bid)}: ${r.reason}`,
    `  ${own}: ${dice(r.reveal[me])}`,
    `  ${theirs}: ${dice(r.reveal[other(me)])}`,
    r.loser === me ? "You lose a die." : `${r.loser} loses a die.`,
  ].join("\n");
}

export function formatState(s: State, gameId: string): string {
  if (s.phase === "awaiting_join") {
    return [
      `Game ${gameId}: Waiting for an opponent to join. Share the game id: ${gameId}`,
      formatRules(s.rules),
    ].join("\n");
  }
  const me = s.player;
  const opp = other(me);
  const lines = [`Round ${s.round}`, formatRules(s.rules)];
  if (s.phase === "game_over") {
    if (s.last_result) lines.push(formatReveal(s.last_result, me, false));
    lines.push(s.winner === me ? "Game over. You win!" : "Game over. You lose.");
    lines.push(QUIT_HINT);
    return lines.join("\n");
  }
  lines.push(`Your dice: ${dice(s.your_dice)}`);
  lines.push(`${opp} has ${diceN(s.dice_counts[opp])}`);
  lines.push(s.bids.length > 0 ? `Bids: ${s.bids.map((b) => `${b.player} ${bidStr(b)}`).join(", ")}` : "No bids yet");
  lines.push(s.turn === me ? "Your turn" : `Waiting on ${s.turn ?? opp}`);
  if (s.last_result) lines.push(formatReveal(s.last_result, me, true));
  return lines.join("\n");
}

export function formatBidOk(b: BidOk, me: Side): string {
  const last = b.bids[b.bids.length - 1];
  const bid = last ? `You bid ${bidStr(last)}.` : "Bid placed.";
  return `${bid} Waiting on ${b.turn ?? other(me)}`;
}

export function formatCalled(c: Called, me: Side): string {
  const lines = [formatReveal(c.result, me, false)];
  if ("game_over" in c) {
    lines.push(c.winner === me ? "Game over. You win!" : "Game over. You lose.");
    lines.push(QUIT_HINT);
  } else {
    lines.push(`Round ${c.round}`);
    lines.push(`Your dice: ${dice(c.your_dice)}`);
    lines.push(`${other(me)} has ${diceN(c.opponent_dice_count)}`);
    lines.push(c.first_bidder === me ? "You bid first" : `${c.first_bidder} bids first`);
  }
  return lines.join("\n");
}

export function formatJoined(j: Joined): string {
  return [
    `You are ${j.player} in game ${j.game_id}`,
    formatRules(j.rules),
    `Your dice: ${dice(j.your_dice)}`,
    `p1 has ${diceN(j.opponent_dice_count)}`,
    j.first_bidder === j.player ? "You bid first" : `${j.first_bidder} bids first`,
  ].join("\n");
}

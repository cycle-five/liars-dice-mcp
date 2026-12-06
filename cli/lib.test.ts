import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseCommand, parseArgs, callTool, formatState, formatBidOk, formatCalled, formatJoined,
} from "./lib.ts";
import type { Board, Rules, State, BidOk, Called, Joined, RoundResult } from "./lib.ts";

test("parseCommand words", () => {
  for (const s of ["check", " CHECK ", "c"]) assert.deepEqual(parseCommand(s), { kind: "check" });
  for (const s of ["lie", "liar", "l"]) assert.deepEqual(parseCommand(s), { kind: "lie" });
  for (const s of ["help", "?"]) assert.deepEqual(parseCommand(s), { kind: "help" });
  for (const s of ["quit", "exit", "q"]) assert.deepEqual(parseCommand(s), { kind: "quit" });
  for (const s of ["", "   "]) assert.deepEqual(parseCommand(s), { kind: "empty" });
});

test("parseCommand bids", () => {
  for (const s of ["bid 3 5", "3 5", "b 3 5"])
    assert.deepEqual(parseCommand(s), { kind: "bid", count: 3, face: 5 });
  for (const s of ["bid 3", "bid x 5", "bid 3 7", "bid 0 2", "bid 2.5 3"]) {
    const c = parseCommand(s);
    assert.equal(c.kind, "invalid", s);
    assert.ok(c.kind === "invalid" && c.message.includes("bid <count> <face>"), s);
  }
});

test("parseCommand unknown", () => {
  const c = parseCommand("dance");
  assert.equal(c.kind, "invalid");
  assert.ok(c.kind === "invalid" && c.message.includes("help"));
});

const payload = '{"result":{"content":[{"type":"text","text":"{\\"ok\\":true}"}]},"jsonrpc":"2.0","id":1}';
const fakeFetch = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;

test("callTool SSE", async () => {
  assert.deepEqual(await callTool("http://x", "t", {}, fakeFetch(`event: message\ndata: ${payload}\n\n`)), { ok: true });
});
test("callTool plain JSON", async () => {
  assert.deepEqual(await callTool("http://x", "t", {}, fakeFetch(payload)), { ok: true });
});
test("callTool isError", async () => {
  const b = '{"result":{"content":[{"type":"text","text":"not your turn"}],"isError":true},"jsonrpc":"2.0","id":1}';
  await assert.rejects(callTool("http://x", "t", {}, fakeFetch(b)), { message: "not your turn" });
});
test("callTool JSON-RPC error", async () => {
  const b = '{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"bad"}}';
  await assert.rejects(callTool("http://x", "t", {}, fakeFetch(b)), { message: "bad" });
});
test("callTool fetch throws", async () => {
  const f = (async () => { throw new Error("boom"); }) as unknown as typeof fetch;
  await assert.rejects(callTool("http://x", "t", {}, f), (e: Error) => e.message.length > 0);
});
test("callTool non-JSON 502", async () => {
  await assert.rejects(callTool("http://x", "t", {}, fakeFetch("<html>oops</html>", 502)), (e: Error) => e.message.includes("502"));
});
test("callTool request shape", async () => {
  let seen: { url: unknown; init: RequestInit | undefined } | undefined;
  const f = (async (url: unknown, init?: RequestInit) => { seen = { url, init }; return new Response(payload); }) as unknown as typeof fetch;
  await callTool("http://x/mcp", "bid", { count: 2 }, f);
  assert.equal(seen!.url, "http://x/mcp");
  assert.equal(seen!.init!.method, "POST");
  const body = JSON.parse(seen!.init!.body as string);
  assert.equal(body.method, "tools/call");
  assert.equal(body.params.name, "bid");
  assert.deepEqual(body.params.arguments, { count: 2 });
});

const rules: Rules = { dice_count: 5, first_bid_rule: "any", wilds: null, starting_player: "p1" };
const board = (o: Partial<Board> = {}): Board => ({
  phase: "bidding", round: 1, dice_counts: { p1: 3, p2: 5 }, bids: [], turn: "p1",
  last_result: null, winner: null, rules, ...o,
});
const state = (o: Partial<State> = {}): State => ({ ...board(), player: "p1", your_dice: [2, 4, 4], ...o });
const result = (loser: "p1" | "p2"): RoundResult => ({
  called_by: "p2", bid: { player: "p1", count: 3, face: 5 }, reveal: { p1: [1, 2], p2: [6, 6, 3] },
  matched: 1, loser, reason: "only 1 five",
});

test("formatState awaiting join", () => {
  const out = formatState(state({ phase: "awaiting_join", your_dice: [], turn: null }), "G123");
  assert.ok(out.includes("Waiting for an opponent to join"));
  assert.ok(out.includes("G123"));
});
test("formatState bidding", () => {
  const s = state({ bids: [{ player: "p2", count: 2, face: 4 }] });
  const out = formatState(s, "g");
  for (const x of ["Your dice: 2 4 4", "p2 bid 2×4", "Your turn", "5"]) assert.ok(out.includes(x), x);
  const o2 = formatState(state({ bids: s.bids, turn: "p2" }), "g");
  assert.ok(o2.includes("Waiting on p2"));
  assert.ok(!o2.includes("Your turn"));
});
test("formatState no bids", () => {
  assert.ok(formatState(state(), "g").includes("No bids yet"));
});
test("formatState last_result", () => {
  const out = formatState(state({ last_result: result("p2") }), "g");
  assert.ok(out.includes("only 1 five"));
  assert.ok(out.includes("1 2") && out.includes("6 6 3"));
});
test("formatState game over", () => {
  assert.ok(formatState(state({ phase: "game_over", winner: "p1", turn: null }), "g").includes("You win"));
  assert.ok(formatState(state({ phase: "game_over", winner: "p2", turn: null }), "g").includes("You lose"));
});

test("formatBidOk", () => {
  const b: BidOk = { ...board({ bids: [{ player: "p1", count: 3, face: 5 }], turn: "p2" }), ok: true };
  const out = formatBidOk(b, "p1");
  assert.ok(out.includes("3×5") && out.includes("Waiting on p2"));
});

test("formatCalled", () => {
  const next = (loser: "p1" | "p2"): Called => ({
    result: result(loser), reveal: result(loser).reveal, your_dice: [5, 5], opponent_dice_count: 4, round: 2, first_bidder: "p1",
  });
  const mine = formatCalled(next("p1"), "p1");
  for (const x of ["only 1 five", "1 2", "6 6 3", "You lose a die", "Round 2", "Your dice: 5 5"]) assert.ok(mine.includes(x), x);
  assert.ok(formatCalled(next("p2"), "p1").includes("p2 loses a die"));
  const over: Called = {
    result: result("p2"), reveal: result("p2").reveal, your_dice: [], game_over: true, winner: "p1", dice_counts: { p1: 1, p2: 0 },
  };
  assert.ok(formatCalled(over, "p1").includes("You win"));
});

test("formatJoined", () => {
  const j: Joined = { game_id: "g", player: "p2", token: "t", your_dice: [1, 2], opponent_dice_count: 5, round: 1, first_bidder: "p2", rules };
  const out = formatJoined(j);
  for (const x of ["You are p2", "Your dice: 1 2", "5", "You bid first"]) assert.ok(out.includes(x), x);
  assert.ok(formatJoined({ ...j, first_bidder: "p1" }).includes("p1 bids first"));
});

test("callTool null body", async () => {
  await assert.rejects(callTool("http://x", "t", {}, fakeFetch("null", 200)), (e: Error) => e.message.includes("200") && !(e instanceof TypeError));
});
test("callTool network error with cause", async () => {
  const f = (async () => { throw new TypeError("fetch failed", { cause: new Error("ECONNREFUSED") }); }) as unknown as typeof fetch;
  await assert.rejects(callTool("http://x", "t", {}, f), { message: "network error: ECONNREFUSED" });
});
test("callTool network error without cause", async () => {
  const f = (async () => { throw new Error("boom"); }) as unknown as typeof fetch;
  await assert.rejects(callTool("http://x", "t", {}, f), (e: Error) => e.message.startsWith("network error: ") && e.message.includes("boom"));
});

test("parseArgs new", () => {
  assert.deepEqual(parseArgs(["new"]), { kind: "new", config: {} });
  assert.deepEqual(
    parseArgs(["new", "--dice", "3", "--wilds", "1", "--first", "loser_leads", "--start", "p1"]),
    { kind: "new", config: { dice_count: 3, wilds: 1, first_bid_rule: "loser_leads", starting_player: "p1" } },
  );
});
test("parseArgs join", () => {
  assert.deepEqual(parseArgs(["join", "abc123"]), { kind: "join", gameId: "abc123" });
});
test("parseArgs usage", () => {
  for (const a of [[], ["join"], ["frob"], ["new", "--dice"], ["new", "--dice", "x"], ["new", "--bogus", "1"]]) {
    assert.equal(parseArgs(a).kind, "usage", JSON.stringify(a));
  }
});

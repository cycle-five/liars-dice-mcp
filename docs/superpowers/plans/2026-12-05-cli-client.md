# CLI Client Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A terminal client that lets a human play one seat of a liar's dice game on the deployed MCP server.

**Architecture:** `cli/lib.ts` holds pure, tested logic (command parsing, JSON-RPC tool call with injected `fetch`, text formatting). `cli/play.ts` is a thin readline prompt over it. No polling: the player types `check`.

**Tech Stack:** Node 24 (runs `.ts` directly via type stripping), `node:test`, `node:readline/promises`, global `fetch`. No new runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-12-05-cli-client-design.md`

## Global Constraints

- No new runtime dependencies. Only new devDependency: `@types/node`.
- Node type stripping: erasable syntax only (no `enum`, no parameter properties, no `namespace`); relative imports carry the `.ts` extension; use `import type` for type-only imports.
- Do not touch `src/` or `wrangler.jsonc`.
- Default server URL: `https://liars-dice-mcp.lothrop.workers.dev/mcp`; override with env `LIARS_DICE_URL`.
- No timers, no polling, no waiting on the opponent.
- Every commit ends with exactly this trailer and no other `Co-Authored-By`:
  `Co-Authored-By: Claude & Lothrop (cycle.five@proton.me)`

## Server contract (read-only reference)

POST to the URL with headers `content-type: application/json` and
`accept: application/json, text/event-stream`, body
`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":<tool>,"arguments":<object>}}`.

The response body is either plain JSON or SSE text containing a line
`data: <json>`. The JSON-RPC result is
`{"content":[{"type":"text","text":<string>}],"isError"?:true}`. On success
`text` is a JSON string (shapes below). On `isError`, `text` is a plain error
message such as `not your turn`. A top-level `{"error":{"message":...}}` is
also possible.

```ts
type Side = "p1" | "p2";
type Bid = { player: Side; count: number; face: number };
type RoundResult = { called_by: Side; bid: Bid; reveal: Record<Side, number[]>;
                     matched: number; loser: Side; reason: string };
type Rules = { dice_count: number; first_bid_rule: string; wilds: number | null; starting_player: string };
type Board = { phase: "awaiting_join" | "bidding" | "game_over"; round: number;
               dice_counts: Record<Side, number>; bids: Bid[]; turn: Side | null;
               last_result: RoundResult | null; winner: Side | null; rules: Rules };

// new_game {dice_count?, first_bid_rule?, wilds?, starting_player?}
type NewGame = { game_id: string; player: "p1"; token: string };
// join_game {game_id}
type Joined = { game_id: string; player: "p2"; token: string; your_dice: number[];
                opponent_dice_count: number; round: number; first_bidder: Side; rules: Rules };
// game_state {game_id, token}
type State = Board & { player: Side; your_dice: number[] };
// bid {game_id, token, count, face}
type BidOk = Board & { ok: true };
// call_lie {game_id, token}
type Called =
  | { result: RoundResult; reveal: Record<Side, number[]>; your_dice: number[];
      opponent_dice_count: number; round: number; first_bidder: Side }
  | { result: RoundResult; reveal: Record<Side, number[]>; your_dice: number[];
      game_over: true; winner: Side; dice_counts: Record<Side, number> };
```

## Review Focus

1. Blank line or unknown word at the prompt → a one-line hint, session continues.
2. `bid` with missing, non-integer, or out-of-range numbers (`bid 3`, `bid x 5`, `bid 3 7`, `bid 0 2`) → rejected locally with a usage line, no request sent.
3. Network failure or non-JSON response → one-line error, session continues.
4. `check` as p1 before anyone has joined (`phase: "awaiting_join"`, `your_dice: []`) → says it is waiting for the opponent to join, and repeats the game id.
5. Ctrl-D / closed stdin → exits cleanly with status 0, no stack trace.

---

### Task 1: `cli/lib.ts` — parsing, tool call, formatting

**Files:**
- Create: `cli/lib.ts`, `cli/lib.test.ts`, `cli/tsconfig.json`
- Modify: `package.json` (scripts, devDependency)

**Interfaces — Produces:**

```ts
export const DEFAULT_URL = "https://liars-dice-mcp.lothrop.workers.dev/mcp";
export type Command =
  | { kind: "check" } | { kind: "lie" } | { kind: "help" } | { kind: "quit" }
  | { kind: "bid"; count: number; face: number }
  | { kind: "empty" }
  | { kind: "invalid"; message: string };
export function parseCommand(line: string): Command;
// Throws Error(message) on isError results, JSON-RPC errors, HTTP/parse failures.
export function callTool<T>(url: string, name: string, args: object, fetchFn?: typeof fetch): Promise<T>;
export function formatState(s: State, gameId: string): string;
export function formatBidOk(b: BidOk, me: Side): string;
export function formatCalled(c: Called, me: Side): string;
export function formatJoined(j: Joined): string;
export const HELP: string;
// plus the contract types above, exported
```

- [ ] **Step 1: Scaffolding.** `npm install -D @types/node`. Create `cli/tsconfig.json` with `target`/`module` ES2022, `moduleResolution: "bundler"`, `strict`, `noEmit`, `skipLibCheck`, `allowImportingTsExtensions`, `erasableSyntaxOnly`, `types: ["node"]`, `include: ["*.ts"]`. In `package.json` set scripts: `"typecheck": "tsc --noEmit && tsc -p cli"`, `"test": "node --test cli/*.test.ts"`, `"play": "node cli/play.ts"`.

- [ ] **Step 2: Write failing tests** in `cli/lib.test.ts` (`node:test`, `node:assert/strict`):

  `parseCommand`:
  - `"check"`, `" CHECK "`, `"c"` → `{kind:"check"}`; `"lie"`, `"liar"`, `"l"` → `{kind:"lie"}`; `"help"`, `"?"` → help; `"quit"`, `"exit"`, `"q"` → quit.
  - `"bid 3 5"`, `"3 5"`, `"b 3 5"` → `{kind:"bid",count:3,face:5}`.
  - `""`, `"   "` → `{kind:"empty"}`.
  - `"bid 3"`, `"bid x 5"`, `"bid 3 7"`, `"bid 0 2"`, `"bid 2.5 3"` → `kind:"invalid"`, message contains `bid <count> <face>`.
  - `"dance"` → `kind:"invalid"`, message contains `help`.

  `callTool` with a fake `fetchFn` returning a `Response`:
  - SSE body `event: message\ndata: {"result":{"content":[{"type":"text","text":"{\"ok\":true}"}]},"jsonrpc":"2.0","id":1}\n\n` → resolves `{ok:true}`.
  - Plain JSON body with the same payload → resolves `{ok:true}`.
  - `result.isError: true` with text `not your turn` → rejects with message `not your turn`.
  - Body `{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"bad"}}` → rejects with message `bad`.
  - `fetchFn` that throws → rejects (message non-empty).
  - Body `<html>oops</html>` with status 502 → rejects, message contains `502`.
  - Asserts the request: method `POST`, body parses to `method: "tools/call"`, `params.name` and `params.arguments` as passed.

  `formatState` (build fixtures from the contract types):
  - `awaiting_join`, `your_dice: []` → contains `Waiting for an opponent to join` and the game id passed in.
  - bidding, me `p1`, `turn: "p1"`, dice `[2,4,4]`, bids `[{p2,2,4}]`, counts `{p1:3,p2:5}` → contains `Your dice: 2 4 4`, `p2 bid 2×4`, `Your turn`, and `5` for the opponent's dice count.
  - same with `turn: "p2"` → contains `Waiting on p2`, not `Your turn`.
  - no bids → contains `No bids yet`.
  - `last_result` set → contains its `reason` and both revealed hands.
  - `game_over`, `winner` = me → contains `You win`; winner = other → `You lose`.

  `formatBidOk`: last bid `{p1,3,5}`, me `p1` → contains `3×5` and `Waiting on p2`.

  `formatCalled`: next-round variant with `result.loser` = me → contains the reason, both hands, `You lose a die`, `Round 2`, `Your dice:` with the new dice; loser = other → `p2 loses a die` (their side name). Game-over variant, winner = me → `You win`.

  `formatJoined`: contains `You are p2`, `Your dice:`, the opponent count, and who bids first (`You bid first` when `first_bidder` is `p2`, else `p1 bids first`).

- [ ] **Step 3:** Run `npm test`. Expected: fails, `cli/lib.ts` not found.

- [ ] **Step 4: Implement `cli/lib.ts`.** `callTool`: read the body as text; if a line starts with `data:` parse the last such line, else parse the whole body; on parse failure throw `Error` naming the HTTP status. Dice render space-separated; a bid renders `<count>×<face>`. `HELP` lists the five commands, one per line.

- [ ] **Step 5:** Run `npm test` (all pass) and `npm run typecheck` (clean).

- [ ] **Step 6: Commit** `feat(cli): command parsing, tool call and formatting`.

### Task 2: `cli/play.ts` — the prompt, docs, version

**Files:**
- Create: `cli/play.ts`
- Modify: `cli/lib.ts` + `cli/lib.test.ts` (only for `parseArgs`), `README.md`, `package.json` (version), `src/worker.ts` is NOT touched

**Interfaces:**
- Consumes: everything Task 1 produces.
- Produces, in `cli/lib.ts`:

```ts
export type Start =
  | { kind: "new"; config: { dice_count?: number; first_bid_rule?: string; wilds?: number | null; starting_player?: string } }
  | { kind: "join"; gameId: string }
  | { kind: "usage"; message: string };
export function parseArgs(argv: string[]): Start;   // argv = process.argv.slice(2)
export const USAGE: string;
```

- [ ] **Step 1: Failing tests for `parseArgs`:**
  - `["new"]` → `{kind:"new",config:{}}`.
  - `["new","--dice","3","--wilds","1","--first","loser_leads","--start","p1"]` → config `{dice_count:3,wilds:1,first_bid_rule:"loser_leads",starting_player:"p1"}`.
  - `["join","abc123"]` → `{kind:"join",gameId:"abc123"}`.
  - `[]`, `["join"]`, `["frob"]`, `["new","--dice"]`, `["new","--dice","x"]`, `["new","--bogus","1"]` → `kind:"usage"`.

  Run `npm test`; expect these to fail.

- [ ] **Step 2: Implement `parseArgs` and `USAGE`** (usage text shows both forms and the four `new` flags). Value validation beyond "integer where an integer is expected" is the server's job. Run `npm test`; all pass.

- [ ] **Step 3: Implement `cli/play.ts`.**
  - URL = `process.env.LIARS_DICE_URL ?? DEFAULT_URL`.
  - `usage` → print message + `USAGE` to stderr, exit 2.
  - `new` → `new_game`; print `Game created. Share this game id:` and the id on its own line, then `You are p1. Type "check" once your opponent has joined.` `join` → `join_game`; print `formatJoined`. A failure here prints `error: <message>` and exits 1.
  - Then a `node:readline/promises` loop with prompt `> `: `parseCommand` each line.
    `empty` → nothing; `invalid` → print message; `help` → `HELP`; `quit` → exit 0;
    `check` → `game_state` → `formatState`; `bid` → `bid` → `formatBidOk`; `lie` → `call_lie` → `formatCalled`.
    Any thrown error prints `error: <message>` and the loop continues.
  - End of input (Ctrl-D) exits 0 with no stack trace.

- [ ] **Step 4: Verify against the live server.** Run two sessions with piped stdin (commands separated by newlines; use `sleep` between writes in a subshell so replies are ordered):
  1. `printf 'check\nquit\n' | npm run -s play new -- --dice 2 --start p1` → prints a 64-hex game id, then `Waiting for an opponent to join`. Exit 0.
  2. Using that id: `printf 'check\nbid 9 6\nlie\ndance\n\nquit\n' | npm run -s play join <id>` → `You are p2`, a board showing `Waiting on p1`, `error: not your turn` twice, the unknown-command hint, exit 0.
  3. `npm run -s play join nope` → `error: ...`, exit 1. `npm run -s play` → usage, exit 2.
  4. `LIARS_DICE_URL=http://127.0.0.1:9/mcp npm run -s play new` → `error: ...`, exit 1, no stack trace.
  5. `printf 'check\n' | npm run -s play new` (stdin closes without `quit`) → exit 0.

  Paste the actual output of each into your report.

- [ ] **Step 5: Docs and version.** README: add a `## Play from a terminal` section after `## Deploy` (the two start commands, the `new` flags, the prompt commands, `LIARS_DICE_URL`, and one line that there is no polling — run `check` when your opponent says they've moved); add `cli/` lines to the Architecture block. `package.json` version → `0.2.0`.

- [ ] **Step 6:** `npm test` and `npm run typecheck` clean. **Commit** `feat(cli): interactive play client`.

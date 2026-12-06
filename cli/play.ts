import { createInterface } from "node:readline/promises";
import {
  DEFAULT_URL, USAGE, HELP, parseArgs, parseCommand, callTool,
  formatState, formatBidOk, formatCalled, formatJoined,
} from "./lib.ts";
import type { NewGame, Joined, State, BidOk, Called, Side } from "./lib.ts";

const url = process.env.LIARS_DICE_URL ?? DEFAULT_URL;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const start = parseArgs(process.argv.slice(2));
if (start.kind === "usage") {
  console.error(`${start.message}\n${USAGE}`);
  process.exit(2);
}

let gameId: string;
let token: string;
let me: Side;
try {
  if (start.kind === "new") {
    const g = await callTool<NewGame>(url, "new_game", start.config);
    ({ game_id: gameId, token, player: me } = g);
    console.log("Game created. Share this game id:");
    console.log(gameId);
    console.log(`You are ${me}. Type "check" once your opponent has joined.`);
  } else {
    const j = await callTool<Joined>(url, "join_game", { game_id: start.gameId });
    ({ game_id: gameId, token, player: me } = j);
    console.log(formatJoined(j));
  }
} catch (e) {
  console.error(`error: ${msg(e)}`);
  process.exit(1);
}

const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "> " });
let closed = false;
rl.on("close", () => { closed = true; });
const prompt = () => { if (!closed) rl.prompt(); };
prompt();
let quit = false;
for await (const line of rl) {
  const cmd = parseCommand(line);
  try {
    if (cmd.kind === "quit") { quit = true; break; }
    else if (cmd.kind === "invalid") console.log(cmd.message);
    else if (cmd.kind === "help") console.log(HELP);
    else if (cmd.kind === "check") {
      console.log(formatState(await callTool<State>(url, "game_state", { game_id: gameId, token }), gameId));
    } else if (cmd.kind === "bid") {
      const b = await callTool<BidOk>(url, "bid", { game_id: gameId, token, count: cmd.count, face: cmd.face });
      console.log(formatBidOk(b, me));
    } else if (cmd.kind === "lie") {
      console.log(formatCalled(await callTool<Called>(url, "call_lie", { game_id: gameId, token }), me));
    }
  } catch (e) {
    console.log(`error: ${msg(e)}`);
  }
  prompt();
}
if (!quit) console.log();
rl.close();

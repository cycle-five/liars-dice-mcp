// worker.ts — MCP server exposing liar's dice tools over the Worker runtime.
// Uses Cloudflare's agents/McpAgent + the official MCP SDK.

import { McpAgent } from "agents/mcp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { GameDO } from "./do";
import { DEFAULT_CONFIG } from "./game";

export { GameDO };

type Env = { GAME: DurableObjectNamespace };

function doStub(env: Env, gameId: string): DurableObjectStub {
  const id = env.GAME.idFromString(gameId);
  return env.GAME.get(id);
}

async function rpc(stub: DurableObjectStub, method: string, args: unknown[]): Promise<unknown> {
  const resp = await stub.fetch(new URL("https://do/" + method, "https://dummy"), {
    method: "POST",
    body: JSON.stringify(args),
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(text || `DO error ${resp.status}`);
  return JSON.parse(text);
}

export class LiarsDiceMCP extends McpAgent<Env, unknown, unknown> {
  server = new McpServer({ name: "liars-dice", version: "0.1.0" });

  async init() {
    const env = this.env;

    this.server.tool(
      "new_game",
      "Create a liar's dice game. Returns game_id (share it — whoever joins plays the other seat), your player token, and rules.",
      {
        dice_count: z.number().int().min(1).max(20).optional().describe("starting dice per player (default 5)"),
        first_bid_rule: z.enum(["challenger", "random", "alternate", "loser_leads", "winner_leads"])
          .optional().describe("who leads each round (default alternate)"),
        wilds: z.number().int().min(1).max(6).nullable().optional().describe("wild face, or null (default)"),
        starting_player: z.enum(["p1", "p2", "random"]).optional().describe("round-1 first bidder (default random)"),
      },
      async (cfg) => {
        const merged = { ...DEFAULT_CONFIG, ...cfg };
        const stub = env.GAME.newUniqueId ? env.GAME.get(env.GAME.newUniqueId()) : null;
        if (!stub) throw new Error("no DO namespace bound");
        const out = await rpc(stub, "newGame", [JSON.stringify(merged)]);
        return { content: [{ type: "text", text: String(out) }] };
      },
    );

    this.server.tool(
      "join_game",
      "Join a liar's dice game by game_id. Returns your token, your dice, and the round-1 board.",
      { game_id: z.string().describe("the game_id from new_game") },
      async ({ game_id }) => {
        const out = await rpc(doStub(env, game_id), "joinGame", []);
        return { content: [{ type: "text", text: String(out) }] };
      },
    );

    this.server.tool(
      "my_hand",
      "Your own dice plus the public board. Poll this to see if it's your turn.",
      { game_id: z.string(), token: z.string() },
      async ({ game_id, token }) => {
        const out = await rpc(doStub(env, game_id), "myHand", [token]);
        return { content: [{ type: "text", text: String(out) }] };
      },
    );

    this.server.tool(
      "bid",
      "Place a bid (count of a face across ALL dice on the table). Must legally raise the previous bid.",
      { game_id: z.string(), token: z.string(), count: z.number().int().min(1), face: z.number().int().min(1).max(6) },
      async (a) => {
        const out = await rpc(doStub(env, a.game_id), "bid", [a.token, a.count, a.face]);
        return { content: [{ type: "text", text: String(out) }] };
      },
    );

    this.server.tool(
      "call_lie",
      "Call liar on the current bid. Resolves the round, reveals all dice, loser drops a die, next round rolls.",
      { game_id: z.string(), token: z.string() },
      async ({ game_id, token }) => {
        const out = await rpc(doStub(env, game_id), "callLie", [token]);
        return { content: [{ type: "text", text: String(out) }] };
      },
    );

    this.server.tool(
      "game_state",
      "Public board plus your own dice. Never shows the opponent's faces.",
      { game_id: z.string(), token: z.string() },
      async ({ game_id, token }) => {
        const out = await rpc(doStub(env, game_id), "state", [token]);
        return { content: [{ type: "text", text: String(out) }] };
      },
    );
  }
}

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(req.url);
    if (url.pathname === "/") {
      return Response.json({
        name: "liars-dice-mcp",
        status: "ok",
        mcp_endpoint: url.origin + "/mcp",
      });
    }
    if (url.pathname.startsWith("/mcp")) {
      return LiarsDiceMCP.mountSse("/mcp")(req, env, ctx) ?? new Response("mount failed", { status: 500 });
    }
    return new Response("not found", { status: 404 });
  },
};

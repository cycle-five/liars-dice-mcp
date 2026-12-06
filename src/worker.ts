// worker.ts — MCP server exposing liar's dice tools over the Worker runtime.
// Stateless: createMcpHandler builds a fresh McpServer per request; all game
// state lives in GameDO.

import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { GameDO } from "./do";
import { DEFAULT_CONFIG } from "./game";

export { GameDO };

type Env = { GAME: DurableObjectNamespace<GameDO> };

// GameDO methods are called over native Durable Object RPC and already return
// JSON strings, which go to the client verbatim.
function game(env: Env, gameId: string) {
  return env.GAME.get(env.GAME.idFromString(gameId));
}

function text(out: string) {
  return { content: [{ type: "text" as const, text: out }] };
}

function createServer(env: Env): McpServer {
  const server = new McpServer({ name: "liars-dice", version: "0.1.1" });

  server.registerTool(
    "new_game",
    {
      description:
        "Create a liar's dice game. Returns game_id (share it — whoever joins plays the other seat), your player token, and rules.",
      inputSchema: {
        dice_count: z.number().int().min(1).max(20).optional().describe("starting dice per player (default 5)"),
        first_bid_rule: z.enum(["challenger", "random", "alternate", "loser_leads", "winner_leads"])
          .optional().describe("who leads each round (default alternate)"),
        wilds: z.number().int().min(1).max(6).nullable().optional().describe("wild face, or null (default)"),
        starting_player: z.enum(["p1", "p2", "random"]).optional().describe("round-1 first bidder (default random)"),
      },
    },
    async (cfg) => {
      const merged = { ...DEFAULT_CONFIG, ...cfg };
      const stub = env.GAME.get(env.GAME.newUniqueId());
      return text(await stub.newGame(JSON.stringify(merged)));
    },
  );

  server.registerTool(
    "join_game",
    {
      description: "Join a liar's dice game by game_id. Returns your token, your dice, and the round-1 board.",
      inputSchema: { game_id: z.string().describe("the game_id from new_game") },
    },
    async ({ game_id }) => text(await game(env, game_id).joinGame()),
  );

  server.registerTool(
    "my_hand",
    {
      description: "Your own dice plus the public board. Poll this to see if it's your turn.",
      inputSchema: { game_id: z.string(), token: z.string() },
    },
    async ({ game_id, token }) => text(await game(env, game_id).myHand(token)),
  );

  server.registerTool(
    "bid",
    {
      description: "Place a bid (count of a face across ALL dice on the table). Must legally raise the previous bid.",
      inputSchema: {
        game_id: z.string(),
        token: z.string(),
        count: z.number().int().min(1),
        face: z.number().int().min(1).max(6),
      },
    },
    async (a) => text(await game(env, a.game_id).bid(a.token, a.count, a.face)),
  );

  server.registerTool(
    "call_lie",
    {
      description:
        "Call liar on the current bid. Resolves the round, reveals all dice, loser drops a die, next round rolls.",
      inputSchema: { game_id: z.string(), token: z.string() },
    },
    async ({ game_id, token }) => text(await game(env, game_id).callLie(token)),
  );

  server.registerTool(
    "game_state",
    {
      description: "Public board plus your own dice. Never shows the opponent's faces.",
      inputSchema: { game_id: z.string(), token: z.string() },
    },
    async ({ game_id, token }) => text(await game(env, game_id).state(token)),
  );

  return server;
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
    if (url.pathname === "/mcp") {
      return createMcpHandler(() => createServer(env))(req, env, ctx);
    }
    return new Response("not found", { status: 404 });
  },
};

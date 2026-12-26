import "dotenv/config";
import path from "node:path";
import { createServer } from "node:http";
import { createClient } from "@supabase/supabase-js";
import express from "express";
import { createApp } from "./app.js";
import { GameService } from "./gameService.js";
import { startRenderKeepAlive } from "./renderKeepAlive.js";
import { createSocketServer, broadcastGameEvent } from "./socketServer.js";
import { SupabasePlayerRepository } from "./supabaseRepository.js";
import { SupabaseTournamentRepository } from "./tournamentRepository.js";

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const port = Number(process.env.PORT ?? "3000");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a valid TCP port");
}

const supabase = createClient(
  requiredEnvironment("SUPABASE_URL"),
  process.env.SUPABASE_SECRET_KEY ||
    requiredEnvironment("SUPABASE_SERVICE_ROLE_KEY"),
  { auth: { persistSession: false, autoRefreshToken: false } }
);
const tournamentRepository = new SupabaseTournamentRepository(supabase);
let socketServer: ReturnType<typeof createSocketServer> | undefined;
const gameService = new GameService(tournamentRepository, (gameId, event, payload) => {
  if (socketServer) broadcastGameEvent(socketServer, gameId, event, payload);
});
const jwtSecret = requiredEnvironment("JWT_SECRET");
const app = createApp({
  repository: new SupabasePlayerRepository(supabase),
  tournamentRepository,
  gameService,
  broadcastTournament: (payload) => {
    socketServer?.emit("tournament:updated", payload);
  },
  config: {
    jwtSecret,
    adminPasswordHash: requiredEnvironment("ADMIN_PASSWORD_HASH"),
    playerPasswordHash: requiredEnvironment("PLAYER_PASSWORD_HASH")
  }
});

app.use(express.static(path.resolve(process.cwd(), "dist/client")));
app.get(/.*/, (request, response, next) => {
  if (request.path.startsWith("/api/")) {
    next();
    return;
  }
  response.sendFile(path.resolve(process.cwd(), "dist/client/index.html"));
});

const server = createServer(app);
socketServer = createSocketServer(server, gameService, jwtSecret);
await gameService.restoreActiveGames();
gameService.startClockTicker();
let stopRenderKeepAlive: (() => void) | undefined;

server.listen(port, () => {
  console.log(`Friends Chess Championship server listening on port ${port}`);
  const renderExternalUrl = process.env.RENDER_EXTERNAL_URL;
  if (renderExternalUrl) {
    stopRenderKeepAlive = startRenderKeepAlive(renderExternalUrl);
  }
});

process.once("SIGTERM", () => {
  stopRenderKeepAlive?.();
  gameService.stopClockTicker();
  socketServer?.close();
});

import { createServer, type AddressInfo } from "node:http";
import { once } from "node:events";
import jwt from "jsonwebtoken";
import { io as createClient, type Socket } from "socket.io-client";
import { afterEach, describe, expect, it } from "vitest";
import { GameService } from "../server/src/gameService.js";
import {
  createSocketServer
} from "../server/src/socketServer.js";
import type {
  GameMoveRecord,
  TournamentGame
} from "../server/src/tournamentTypes.js";

const secret = "socket-test-secret-with-enough-randomness";
const initialFen =
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const tournamentId = "00000000-0000-4000-8000-000000000001";
const game: TournamentGame = {
  id: "game-1",
  tournamentId,
  roundId: "round-1",
  roundNumber: 1,
  whitePlayerId: "white-player",
  blackPlayerId: "black-player",
  status: "active",
  result: null,
  resultReason: null,
  fen: initialFen,
  ply: 0,
  turn: "w",
  whiteTimeMs: 600000,
  blackTimeMs: 600000,
  whiteReadyAt: new Date().toISOString(),
  blackReadyAt: new Date().toISOString(),
  startedAt: new Date().toISOString(),
  turnStartedAt: new Date().toISOString(),
  scheduledAt: null,
  drawOfferBy: null,
  endedAt: null
};

class SocketGamePersistence {
  async getGame(gameId: string): Promise<TournamentGame | null> {
    return gameId === game.id ? game : null;
  }

  async listActiveGames(): Promise<TournamentGame[]> {
    return [game];
  }

  async listMoves(): Promise<GameMoveRecord[]> {
    return [];
  }

  async listMovesForActiveGames(): Promise<Map<string, GameMoveRecord[]>> {
    return new Map([[game.id, []]]);
  }

  async setReady(): Promise<TournamentGame | null> {
    return game;
  }

  async saveMove(): Promise<TournamentGame | null> {
    return game;
  }

  async finishGame(): Promise<boolean> {
    return false;
  }

  async offerDraw(): Promise<TournamentGame | null> {
    return game;
  }

  async respondDraw(): Promise<TournamentGame | null> {
    return game;
  }
}

function authToken(
  subject: string,
  eventId = tournamentId
): string {
  return jwt.sign(
    { role: "player", tournamentId: eventId },
    secret,
    { subject, expiresIn: "1h" }
  );
}

function waitFor<T>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off("connect_error", onConnectError);
      reject(new Error(`Timed out waiting for ${event}`));
    }, 3000);
    const onConnectError = (error: Error) => {
      clearTimeout(timeout);
      reject(error);
    };
    socket.once("connect_error", onConnectError);
    socket.once(event, (payload: T) => {
      clearTimeout(timeout);
      socket.off("connect_error", onConnectError);
      resolve(payload);
    });
  });
}

describe("authenticated game sockets", () => {
  let closeServer: (() => Promise<void>) | undefined;
  let clients: Socket[] = [];

  afterEach(async () => {
    for (const client of clients) client.disconnect();
    clients = [];
    await closeServer?.();
    closeServer = undefined;
  });

  async function startServer(): Promise<string> {
    const httpServer = createServer();
    const socketServer = createSocketServer(
      httpServer,
      new GameService(new SocketGamePersistence(), () => {}),
      secret
    );
    httpServer.listen(0, "127.0.0.1");
    await once(httpServer, "listening");
    const address = httpServer.address() as AddressInfo;
    closeServer = () =>
      new Promise((resolve) => socketServer.close(() => resolve()));
    return `http://127.0.0.1:${address.port}`;
  }

  it("rejects unauthenticated connections and prevents spectators joining or moving", async () => {
    const url = await startServer();
    const unauthenticated = createClient(url, {
      transports: ["websocket"],
      reconnection: false
    });
    clients.push(unauthenticated);
    await expect(waitFor(unauthenticated, "connect_error")).rejects.toThrow();

    const spectator = createClient(url, {
      auth: { token: authToken("spectator") },
      transports: ["websocket"],
      reconnection: false
    });
    clients.push(spectator);
    await waitFor(spectator, "connect");

    spectator.emit("game:join", { gameId: game.id });
    await expect(waitFor<{ code: string }>(spectator, "game:error")).resolves.toMatchObject({
      code: "not_a_game_participant"
    });

    spectator.emit("game:not-ready", { gameId: game.id });
    await expect(waitFor<{ code: string }>(spectator, "game:error")).resolves.toMatchObject({
      code: "not_a_game_participant"
    });

    spectator.emit("game:move", {
      gameId: game.id,
      from: "e2",
      to: "e4",
      promotion: null
    });
    await expect(waitFor<{ code: string }>(spectator, "game:error")).resolves.toMatchObject({
      code: "not_a_game_participant"
    });
  });

  it("sends the current game state to an authenticated participant", async () => {
    const url = await startServer();
    const player = createClient(url, {
      auth: { token: authToken("white-player") },
      transports: ["websocket"],
      reconnection: false
    });
    clients.push(player);
    await waitFor(player, "connect");
    player.emit("game:join", { gameId: game.id });
    await expect(waitFor<{ gameId: string; fen: string }>(player, "game:state")).resolves.toMatchObject({
      gameId: game.id,
      fen: initialFen
    });
  });

  it("does not allow a player token from another tournament to access a game", async () => {
    const url = await startServer();
    const player = createClient(url, {
      auth: {
        token: authToken("white-player", "00000000-0000-4000-8000-000000000002")
      },
      transports: ["websocket"],
      reconnection: false
    });
    clients.push(player);
    await waitFor(player, "connect");
    player.emit("game:join", { gameId: game.id });
    await expect(
      waitFor<{ code: string }>(player, "game:error")
    ).resolves.toMatchObject({ code: "game_not_in_tournament" });
  });
});

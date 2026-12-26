import type { Server as HttpServer } from "node:http";
import { Server as SocketServer, type Socket } from "socket.io";
import { GameActionError, GameService } from "./gameService.js";
import { verifyAuthToken } from "./auth.js";

interface SocketIdentity {
  userId: string;
  role: "player" | "admin";
  tournamentId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function eventGameId(payload: unknown): string {
  if (!isRecord(payload) || typeof payload.gameId !== "string") {
    throw new GameActionError("invalid_event_payload");
  }
  return payload.gameId;
}

function sendError(
  socket: Socket,
  event: string,
  error: unknown
): void {
  if (error instanceof GameActionError) {
    socket.emit("game:error", { event, code: error.code });
    return;
  }
  console.error(`Socket event ${event} failed:`, error);
  socket.emit("game:error", { event, code: "internal_server_error" });
}

export function createSocketServer(
  httpServer: HttpServer,
  gameService: GameService,
  jwtSecret: string
): SocketServer {
  const io = new SocketServer(httpServer, { serveClient: false });

  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    const identity =
      typeof token === "string" ? verifyAuthToken(token, jwtSecret) : null;
    if (!identity) {
      next(new Error("authentication_required"));
      return;
    }
    socket.data.identity = {
      userId: identity.sub,
      role: identity.role,
      ...(identity.tournamentId ? { tournamentId: identity.tournamentId } : {})
    } satisfies SocketIdentity;
    next();
  });

  io.on("connection", (socket) => {
    const identity = socket.data.identity as SocketIdentity;

    socket.on("game:join", (payload: unknown) => {
      const event = "game:join";
      void (async () => {
        try {
          const gameId = eventGameId(payload);
          const firstState = await gameService.getState(
            gameId,
            identity.userId,
            identity.tournamentId
          );
          await socket.join(`game:${gameId}`);
          const currentState = await gameService.getState(
            gameId,
            identity.userId,
            identity.tournamentId
          );
          socket.emit("game:state", currentState ?? firstState);
        } catch (error) {
          sendError(socket, event, error);
        }
      })();
    });

    const setPlayerReady = (event: string, ready: boolean) => (payload: unknown) => {
      void (async () => {
        try {
          const state = await gameService.setReady(
            eventGameId(payload),
            identity.userId,
            ready,
            identity.tournamentId
          );
          socket.emit("game:state", state);
        } catch (error) {
          sendError(socket, event, error);
        }
      })();
    };
    socket.on("game:ready", setPlayerReady("game:ready", true));
    socket.on("game:not-ready", setPlayerReady("game:not-ready", false));

    socket.on("game:move", (payload: unknown) => {
      const event = "game:move";
      void (async () => {
        try {
          if (
            !isRecord(payload) ||
            typeof payload.from !== "string" ||
            typeof payload.to !== "string" ||
            (payload.promotion !== undefined &&
              payload.promotion !== null &&
              !["q", "r", "b", "n"].includes(String(payload.promotion)))
          ) {
            throw new GameActionError("invalid_event_payload");
          }
          const state = await gameService.move(
            eventGameId(payload),
            identity.userId,
            payload.from,
            payload.to,
            typeof payload.promotion === "string" ? payload.promotion : null,
            identity.tournamentId
          );
          socket.emit("game:state", state);
        } catch (error) {
          sendError(socket, event, error);
        }
      })();
    });

    socket.on("game:resign", (payload: unknown) => {
      const event = "game:resign";
      void (async () => {
        try {
          await gameService.resign(
            eventGameId(payload),
            identity.userId,
            identity.tournamentId
          );
        } catch (error) {
          sendError(socket, event, error);
        }
      })();
    });

    socket.on("game:draw:offer", (payload: unknown) => {
      const event = "game:draw:offer";
      void (async () => {
        try {
          const state = await gameService.offerDraw(
            eventGameId(payload),
            identity.userId,
            identity.tournamentId
          );
          socket.emit("game:state", state);
        } catch (error) {
          sendError(socket, event, error);
        }
      })();
    });

    socket.on("game:draw:respond", (payload: unknown) => {
      const event = "game:draw:respond";
      void (async () => {
        try {
          if (!isRecord(payload) || typeof payload.accept !== "boolean") {
            throw new GameActionError("invalid_event_payload");
          }
          const state = await gameService.respondDraw(
            eventGameId(payload),
            identity.userId,
            payload.accept,
            identity.tournamentId
          );
          socket.emit("game:state", state);
        } catch (error) {
          sendError(socket, event, error);
        }
      })();
    });
  });

  return io;
}

export function broadcastGameEvent(
  io: SocketServer,
  gameId: string,
  event: string,
  payload: unknown
): void {
  io.to(`game:${gameId}`).emit(event, payload);
}

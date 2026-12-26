import bcrypt from "bcryptjs";
import express, { type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import jwt from "jsonwebtoken";
import { authenticate, type AuthClaims } from "./auth.js";
import { GameActionError, GameService } from "./gameService.js";
import {
  assertNextRoundPublishable,
  calculateStandings,
  pairNextRound,
  TournamentRuleError
} from "./tournamentLogic.js";
import type { TournamentStore } from "./tournamentRepository.js";
import type { GameResult } from "./tournamentTypes.js";
import type {
  AppConfig,
  PlayerRecord,
  PlayerRepository,
  PublicPlayer
} from "./types.js";

interface AppDependencies {
  repository: PlayerRepository;
  config: AppConfig;
  tournamentRepository?: TournamentStore;
  gameService?: GameService;
  broadcastTournament?: (payload: unknown) => void;
}

function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFutureTimestamp(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value
    ) &&
    Number.isFinite(Date.parse(value)) &&
    Date.parse(value) > Date.now()
  );
}

function isGameResult(value: unknown): value is Exclude<GameResult, "bye"> {
  return (
    value === "white_win" ||
    value === "draw" ||
    value === "black_win" ||
    value === "double_forfeit"
  );
}

function routeUuid(request: Request, key: string): string | null {
  const value = request.params[key];
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value
    )
    ? value
    : null;
}

function publicPlayer(player: PlayerRecord): PublicPlayer {
  return {
    id: player.id,
    displayName: player.displayName,
    status: player.status,
    createdAt: player.createdAt
  };
}

function issueToken(
  subject: string,
  role: AuthClaims["role"],
  secret: string
): string {
  return jwt.sign({ role }, secret, { subject, expiresIn: "12h" });
}

function isDatabaseConflict(error: unknown): boolean {
  return (
    isRecord(error) &&
    (error.code === "23505" || error.message === "registration_closed")
  );
}

function asyncRoute(
  handler: (request: Request, response: Response) => Promise<void>
) {
  return (request: Request, response: Response, next: NextFunction): void => {
    void handler(request, response).catch(next);
  };
}

export function createApp({
  repository,
  config,
  tournamentRepository,
  gameService,
  broadcastTournament = () => {}
}: AppDependencies) {
  const app = express();
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false
  });
  const registrationLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false
  });

  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb" }));

  app.get("/api/health", (_request, response) => {
    response.json({ status: "ok" });
  });

  app.post(
    "/api/auth/register",
    registrationLimiter,
    asyncRoute(async (request, response) => {
      const body = request.body as unknown;
      if (
        !isRecord(body) ||
        typeof body.name !== "string" ||
        typeof body.password !== "string"
      ) {
        response.status(400).json({ error: "invalid_registration" });
        return;
      }

      const displayName = body.name.trim().replace(/\s+/g, " ");
      const normalizedName = normalizeName(displayName);
      if (
        displayName.length < 1 ||
        displayName.length > 32 ||
        body.password.length < 8 ||
        Buffer.byteLength(body.password, "utf8") > 72
      ) {
        response.status(400).json({ error: "invalid_registration" });
        return;
      }
      if (!(await bcrypt.compare(body.password, config.playerPasswordHash))) {
        response.status(401).json({ error: "invalid_player_password" });
        return;
      }

      try {
        const player = await repository.registerPlayer(
          displayName,
          normalizedName,
          config.playerPasswordHash
        );
        response.status(201).json({
          player: publicPlayer(player),
          message: "Registration submitted for admin approval."
        });
      } catch (error) {
        if (isDatabaseConflict(error)) {
          response.status(409).json({ error: "name_taken_or_registration_closed" });
          return;
        }
        throw error;
      }
    })
  );

  app.post(
    "/api/auth/login",
    loginLimiter,
    asyncRoute(async (request, response) => {
      const body = request.body as unknown;
      if (
        !isRecord(body) ||
        typeof body.name !== "string" ||
        typeof body.password !== "string"
      ) {
        response.status(400).json({ error: "invalid_credentials" });
        return;
      }

      const player = await repository.findPlayerByName(normalizeName(body.name));
      if (
        !player ||
        !(await bcrypt.compare(body.password, config.playerPasswordHash))
      ) {
        response.status(401).json({ error: "invalid_credentials" });
        return;
      }
      if (player.status !== "approved") {
        response.status(403).json({ error: "player_not_approved" });
        return;
      }

      response.json({
        token: issueToken(player.id, "player", config.jwtSecret),
        player: publicPlayer(player)
      });
    })
  );

  app.post(
    "/api/admin/login",
    loginLimiter,
    asyncRoute(async (request, response) => {
      const body = request.body as unknown;
      if (!isRecord(body) || typeof body.password !== "string") {
        response.status(400).json({ error: "invalid_credentials" });
        return;
      }
      if (!(await bcrypt.compare(body.password, config.adminPasswordHash))) {
        response.status(401).json({ error: "invalid_credentials" });
        return;
      }

      response.json({
        token: issueToken("admin", "admin", config.jwtSecret)
      });
    })
  );

  app.get(
    "/api/admin/players",
    authenticate(config.jwtSecret, "admin"),
    asyncRoute(async (_request, response) => {
      const players = await repository.listPlayers();
      response.json({ players: players.map(publicPlayer) });
    })
  );

  app.post(
    "/api/admin/players/:id/approve",
    authenticate(config.jwtSecret, "admin"),
    asyncRoute(async (request, response) => {
      if (
        typeof request.params.id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          request.params.id
        )
      ) {
        response.status(400).json({ error: "invalid_player_id" });
        return;
      }
      const player = await repository.approvePlayer(request.params.id);
      if (!player) {
        response.status(409).json({ error: "player_not_pending_or_registration_closed" });
        return;
      }
      response.json({ player: publicPlayer(player) });
    })
  );

  app.post(
    "/api/admin/tournament/start",
    authenticate(config.jwtSecret, "admin"),
    asyncRoute(async (_request, response) => {
      const result = await repository.startTournament();
      if (result === "not_enough_approved") {
        response.status(409).json({
          error: "at_least_7_approved_players_required"
        });
        return;
      }
      if (result === "max_players_exceeded") {
        response.status(409).json({
          error: "maximum_15_approved_players"
        });
        return;
      }
      if (result === "already_started") {
        response.status(409).json({ error: "tournament_already_started" });
        return;
      }
      broadcastTournament({ type: "tournament_started" });
      response.json({ status: "running" });
    })
  );

  if (tournamentRepository && gameService) {
    app.get(
      "/api/tournament/standings",
      asyncRoute(async (_request, response) => {
        const [players, games] = await Promise.all([
          tournamentRepository.listPlayers(),
          tournamentRepository.listGames()
        ]);
        const standings = calculateStandings(
          players.filter(
            (player) => player.status === "approved" || player.status === "withdrawn"
          ),
          games
        );
        response.json({ standings });
      })
    );

    app.get(
      "/api/tournament/rounds",
      asyncRoute(async (_request, response) => {
        const [rounds, games, players] = await Promise.all([
          tournamentRepository.listRounds(),
          tournamentRepository.listGames(),
          tournamentRepository.listPlayers()
        ]);
        const playerNames = new Map(
          players.map((player) => [player.id, player.displayName])
        );
        response.json({
          rounds: rounds.map((round) => ({
            roundNumber: round.round_number,
            status: round.status,
            publishedAt: round.published_at,
            games: games
              .filter((game) => game.roundId === round.id)
              .map((game) => ({
                id: game.id,
                whitePlayerId: game.whitePlayerId,
                whiteName: playerNames.get(game.whitePlayerId) ?? "Unknown player",
                blackPlayerId: game.blackPlayerId,
                blackName: game.blackPlayerId
                  ? playerNames.get(game.blackPlayerId) ?? "Unknown player"
                  : null,
                status: game.status,
                result: game.result,
                resultReason: game.resultReason,
                scheduledAt: game.scheduledAt
              }))
          }))
        });
      })
    );

    app.post(
      "/api/admin/rounds/publish",
      authenticate(config.jwtSecret, "admin"),
      asyncRoute(async (_request, response) => {
        const [players, games, rounds] = await Promise.all([
          tournamentRepository.listPlayers(),
          tournamentRepository.listGames(),
          tournamentRepository.listRounds()
        ]);
        let roundNumber: number;
        try {
          roundNumber = assertNextRoundPublishable(rounds.length, games);
        } catch (error) {
          if (!(error instanceof TournamentRuleError)) throw error;
          response.status(409).json({ error: error.code });
          return;
        }
        const pairing = pairNextRound(players, games);
        const roundId = await tournamentRepository.publishRound(
          roundNumber,
          pairing.pairs,
          pairing.byes
        );
        broadcastTournament({ type: "round_published", roundNumber, roundId });
        response.status(201).json({ roundNumber, roundId, ...pairing });
      })
    );

    app.get(
      "/api/games/:id/state",
      authenticate(config.jwtSecret, "player"),
      asyncRoute(async (request, response) => {
        const gameId = routeUuid(request, "id");
        const playerId = request.auth?.sub;
        if (!gameId) {
          response.status(400).json({ error: "invalid_game_id" });
          return;
        }
        if (!playerId) {
          response.status(401).json({ error: "authentication_required" });
          return;
        }
        response.json({
          state: await gameService.getState(gameId, playerId)
        });
      })
    );

    app.get(
      "/api/games/:id/moves",
      authenticate(config.jwtSecret, "player"),
      asyncRoute(async (request, response) => {
        const gameId = routeUuid(request, "id");
        const playerId = request.auth?.sub;
        if (!gameId) {
          response.status(400).json({ error: "invalid_game_id" });
          return;
        }
        if (!playerId) {
          response.status(401).json({ error: "authentication_required" });
          return;
        }
        await gameService.getState(gameId, playerId);
        response.json({ moves: await tournamentRepository.listMoves(gameId) });
      })
    );

    app.get(
      "/api/games/:id/schedule",
      authenticate(config.jwtSecret, "player"),
      asyncRoute(async (request, response) => {
        const gameId = routeUuid(request, "id");
        const playerId = request.auth?.sub;
        if (!gameId) {
          response.status(400).json({ error: "invalid_game_id" });
          return;
        }
        if (!playerId) {
          response.status(401).json({ error: "authentication_required" });
          return;
        }
        const state = await gameService.getState(gameId, playerId);
        const proposals = await tournamentRepository.listScheduleProposals(
          gameId
        );
        response.json({ scheduledAt: state.scheduledAt, proposals });
      })
    );

    app.post(
      "/api/games/:id/schedule/propose",
      authenticate(config.jwtSecret, "player"),
      asyncRoute(async (request, response) => {
        const gameId = routeUuid(request, "id");
        const playerId = request.auth?.sub;
        const proposedAt = request.body?.proposedAt;
        if (!gameId || !playerId || !isRecord(request.body) || typeof proposedAt !== "string") {
          response.status(400).json({ error: "invalid_schedule" });
          return;
        }
        if (!isFutureTimestamp(proposedAt)) {
          response.status(400).json({ error: "schedule_must_be_a_future_utc_time" });
          return;
        }
        const proposal = await tournamentRepository.proposeSchedule(
          gameId,
          playerId,
          proposedAt
        );
        if (!proposal) {
          response.status(409).json({ error: "schedule_proposal_unavailable" });
          return;
        }
        broadcastTournament({ type: "schedule_proposed", gameId, proposalId: proposal.id });
        response.status(201).json({ proposal });
      })
    );

    app.post(
      "/api/games/:id/schedule/:proposalId/respond",
      authenticate(config.jwtSecret, "player"),
      asyncRoute(async (request, response) => {
        const gameId = routeUuid(request, "id");
        const proposalId = routeUuid(request, "proposalId");
        const playerId = request.auth?.sub;
        const body = request.body as unknown;
        if (
          !playerId ||
          !gameId ||
          !proposalId ||
          !isRecord(body) ||
          (body.action !== "accept" && body.action !== "counter")
        ) {
          response.status(400).json({ error: "invalid_schedule_response" });
          return;
        }
        let counterAt: string | null = null;
        if (body.action === "counter") {
          if (typeof body.proposedAt !== "string" || !isFutureTimestamp(body.proposedAt)) {
            response.status(400).json({ error: "invalid_schedule" });
            return;
          }
          counterAt = body.proposedAt;
        }
        const proposals = await tournamentRepository.listScheduleProposals(gameId);
        if (!proposals.some((item) => item.id === proposalId)) {
          response.status(404).json({ error: "schedule_proposal_not_found" });
          return;
        }
        const proposal = await tournamentRepository.respondSchedule(
          proposalId,
          playerId,
          body.action,
          counterAt
        );
        if (!proposal || proposal.gameId !== gameId) {
          response.status(409).json({ error: "schedule_response_unavailable" });
          return;
        }
        broadcastTournament({
          type: "schedule_response",
          gameId,
          proposalId: proposal.id
        });
        response.json({ proposal });
      })
    );

    app.post(
      "/api/admin/games/:id/schedule",
      authenticate(config.jwtSecret, "admin"),
      asyncRoute(async (request, response) => {
        const gameId = routeUuid(request, "id");
        const body = request.body as unknown;
        if (!gameId || !isRecord(body) || typeof body.proposedAt !== "string") {
          response.status(400).json({ error: "invalid_schedule" });
          return;
        }
        if (!isFutureTimestamp(body.proposedAt)) {
          response.status(400).json({ error: "schedule_must_be_a_future_utc_time" });
          return;
        }
        const game = await tournamentRepository.setAdminSchedule(
          gameId,
          body.proposedAt
        );
        if (!game) {
          response.status(409).json({ error: "admin_schedule_unavailable" });
          return;
        }
        broadcastTournament({ type: "schedule_updated", gameId: game.id });
        response.json({ game });
      })
    );

    app.post(
      "/api/admin/games/:id/forfeit",
      authenticate(config.jwtSecret, "admin"),
      asyncRoute(async (request, response) => {
        const gameId = routeUuid(request, "id");
        const body = request.body as unknown;
        if (
          !gameId ||
          !isRecord(body) ||
          typeof body.whiteAbsent !== "boolean" ||
          typeof body.blackAbsent !== "boolean" ||
          (!body.whiteAbsent && !body.blackAbsent)
        ) {
          response.status(400).json({ error: "invalid_forfeit" });
          return;
        }
        const result =
          body.whiteAbsent && body.blackAbsent
            ? "double_forfeit"
            : body.whiteAbsent
              ? "black_win"
              : "white_win";
        const recorded = await tournamentRepository.recordForfeit(
          gameId,
          result
        );
        if (!recorded) {
          response.status(409).json({
            error: "forfeit_requires_agreed_time_and_10_minutes_without_readiness"
          });
          return;
        }
        const game = await tournamentRepository.getGame(gameId);
        if (game) await gameService.applyAdminResult(game);
        broadcastTournament({ type: "result_updated", gameId });
        response.json({ result });
      })
    );

    app.post(
      "/api/admin/games/:id/result",
      authenticate(config.jwtSecret, "admin"),
      asyncRoute(async (request, response) => {
        const gameId = routeUuid(request, "id");
        const body = request.body as unknown;
        if (
          !gameId ||
          !isRecord(body) ||
          !isGameResult(body.result)
        ) {
          response.status(400).json({ error: "invalid_game_result" });
          return;
        }
        const updated = await tournamentRepository.overrideResult(
          gameId,
          body.result
        );
        if (!updated) {
          response.status(404).json({ error: "game_not_found" });
          return;
        }
        const game = await tournamentRepository.getGame(gameId);
        if (game) await gameService.applyAdminResult(game);
        broadcastTournament({ type: "result_updated", gameId });
        response.json({ game });
      })
    );

    app.post(
      "/api/admin/players/:id/withdraw",
      authenticate(config.jwtSecret, "admin"),
      asyncRoute(async (request, response) => {
        const playerId = routeUuid(request, "id");
        if (!playerId) {
          response.status(400).json({ error: "invalid_player_id" });
          return;
        }
        const player = await tournamentRepository.withdrawPlayer(playerId);
        if (!player) {
          response.status(404).json({ error: "approved_player_not_found" });
          return;
        }
        broadcastTournament({ type: "player_withdrawn", playerId: player.id });
        response.json({ player });
      })
    );
  }

  app.use(
    (error: unknown, _request: Request, response: Response, _next: NextFunction) => {
      if (error instanceof GameActionError) {
        const status =
          error.code === "game_not_found"
            ? 404
            : error.code === "not_a_game_participant"
              ? 403
              : 409;
        response.status(status).json({ error: error.code });
        return;
      }
      if (isRecord(error) && error.type === "entity.parse.failed") {
        response.status(400).json({ error: "invalid_json" });
        return;
      }
      console.error("Request failed:", error);
      response.status(500).json({ error: "internal_server_error" });
    }
  );

  return app;
}

import { Chess, type Color } from "chess.js";
import type {
  GameMoveRecord,
  GameResult,
  TournamentGame
} from "./tournamentTypes.js";

const INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export class GameActionError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "GameActionError";
  }
}

export interface GameState {
  gameId: string;
  roundNumber: number;
  whitePlayerId: string;
  blackPlayerId: string | null;
  status: TournamentGame["status"];
  result: GameResult | null;
  resultReason: string | null;
  fen: string;
  turn: "w" | "b";
  whiteTimeMs: number;
  blackTimeMs: number;
  whiteReady: boolean;
  blackReady: boolean;
  scheduledAt: string | null;
  drawOfferBy: string | null;
  ply: number;
}

interface GamePersistence {
  getGame(gameId: string): Promise<TournamentGame | null>;
  listActiveGames(): Promise<TournamentGame[]>;
  listMoves(gameId: string): Promise<GameMoveRecord[]>;
  listMovesForActiveGames(
    games: TournamentGame[]
  ): Promise<Map<string, GameMoveRecord[]>>;
  setReady(
    gameId: string,
    playerId: string,
    ready: boolean
  ): Promise<TournamentGame | null>;
  saveMove(input: {
    game: TournamentGame;
    playerId: string;
    from: string;
    to: string;
    promotion: string | null;
    san: string;
    fen: string;
    whiteTimeMs: number;
    blackTimeMs: number;
    nextTurn: "w" | "b";
    playedAt: string;
  }): Promise<TournamentGame | null>;
  finishGame(input: {
    gameId: string;
    result: Exclude<GameResult, "bye">;
    reason: string;
    whiteTimeMs: number;
    blackTimeMs: number;
    endedAt: string;
  }): Promise<boolean>;
  offerDraw(gameId: string, playerId: string): Promise<TournamentGame | null>;
  respondDraw(
    gameId: string,
    playerId: string,
    accept: boolean
  ): Promise<TournamentGame | null>;
}

type GameEvent =
  | "game:state"
  | "game:ready:changed"
  | "game:started"
  | "game:move:accepted"
  | "game:draw:offered"
  | "game:draw:declined"
  | "game:result"
  | "game:clock";

type Broadcaster = (
  gameId: string,
  event: GameEvent,
  payload: unknown
) => void;

interface ActiveGame {
  game: TournamentGame;
  chess: Chess;
}

export function automaticGameResult(
  chess: Chess
): { result: Exclude<GameResult, "bye">; reason: string } | null {
  if (chess.isCheckmate()) {
    return {
      result: chess.turn() === "w" ? "black_win" : "white_win",
      reason: "checkmate"
    };
  }
  if (chess.isStalemate()) return { result: "draw", reason: "stalemate" };
  if (chess.isInsufficientMaterial()) {
    return { result: "draw", reason: "insufficient_material" };
  }
  if (chess.isThreefoldRepetition()) {
    return { result: "draw", reason: "threefold_repetition" };
  }
  if (chess.isDrawByFiftyMoves()) {
    return { result: "draw", reason: "fifty_move_rule" };
  }
  return null;
}

export function timeoutResult(
  chess: Chess,
  flaggedColor: Color
): Exclude<GameResult, "bye"> {
  if (chess.isInsufficientMaterial()) return "draw";
  return flaggedColor === "w" ? "black_win" : "white_win";
}

export class GameService {
  private readonly activeGames = new Map<string, ActiveGame>();
  private readonly locks = new Map<string, Promise<void>>();
  private readonly lastClockBroadcast = new Map<string, number>();
  private ticker: NodeJS.Timeout | undefined;

  constructor(
    private readonly persistence: GamePersistence,
    private readonly broadcast: Broadcaster,
    private readonly now: () => number = Date.now
  ) {}

  async restoreActiveGames(): Promise<void> {
    const games = await this.persistence.listActiveGames();
    const movesByGame = await this.persistence.listMovesForActiveGames(games);

    for (const game of games) {
      const chess = this.replay(game, movesByGame.get(game.id) ?? []);
      this.activeGames.set(game.id, { game, chess });
      if (chess.isGameOver()) {
        await this.finishForChessResult(game.id, chess);
      }
    }
  }

  startClockTicker(): void {
    if (this.ticker) return;
    this.ticker = setInterval(() => {
      void this.tick().catch((error: unknown) => {
        console.error("Game clock tick failed:", error);
      });
    }, 250);
    this.ticker.unref();
  }

  stopClockTicker(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = undefined;
  }

  async getState(
    gameId: string,
    playerId: string,
    tournamentId?: string
  ): Promise<GameState> {
    const game = await this.persistence.getGame(gameId);
    if (!game) throw new GameActionError("game_not_found");
    this.assertParticipant(game, playerId);
    this.assertTournament(game, tournamentId);

    if (game.status === "active") {
      let active = this.activeGames.get(gameId);
      if (!active) {
        active = {
          game,
          chess: this.replay(game, await this.persistence.listMoves(gameId))
        };
        this.activeGames.set(gameId, active);
      }
      return this.toState(active);
    }
    return this.toState({ game, chess: new Chess(game.fen ?? INITIAL_FEN) });
  }

  async setReady(
    gameId: string,
    playerId: string,
    ready: boolean,
    tournamentId?: string
  ): Promise<GameState> {
    return this.exclusive(gameId, async () => {
      const previous = await this.persistence.getGame(gameId);
      if (!previous) throw new GameActionError("game_not_found");
      this.assertParticipant(previous, playerId);
      this.assertTournament(previous, tournamentId);
      const updated = await this.persistence.setReady(gameId, playerId, ready);
      if (!updated) throw new GameActionError("ready_change_unavailable");
      const game = { ...updated, roundNumber: previous.roundNumber };
      const started = previous.status !== "active" && game.status === "active";
      if (game.status === "active") {
        const active = this.activeGames.get(gameId);
        this.activeGames.set(gameId, {
          game,
          chess: active?.chess ?? new Chess(game.fen ?? INITIAL_FEN)
        });
      }
      const state = this.toState({
        game,
        chess: this.activeGames.get(gameId)?.chess ?? new Chess(game.fen ?? INITIAL_FEN)
      });
      this.broadcast(gameId, "game:ready:changed", state);
      if (started) this.broadcast(gameId, "game:started", state);
      return state;
    });
  }

  async move(
    gameId: string,
    playerId: string,
    from: string,
    to: string,
    promotion: string | null,
    tournamentId?: string
  ): Promise<GameState> {
    return this.exclusive(gameId, async () => {
      const active = await this.loadActive(gameId, playerId, tournamentId);
      const game = active.game;
      if (game.status !== "active" || !game.turnStartedAt) {
        throw new GameActionError("game_not_active");
      }
      const expectedPlayer =
        game.turn === "w" ? game.whitePlayerId : game.blackPlayerId;
      if (expectedPlayer !== playerId) {
        throw new GameActionError("not_your_turn");
      }

      const now = this.now();
      const elapsed = Math.max(0, now - Date.parse(game.turnStartedAt));
      const remaining =
        (game.turn === "w" ? game.whiteTimeMs : game.blackTimeMs) - elapsed;
      if (remaining <= 0) {
        await this.finishTimeout(active, now);
        throw new GameActionError("time_expired");
      }

      let chessMove;
      try {
        chessMove = active.chess.move({
          from,
          to,
          ...(promotion ? { promotion } : {})
        });
      } catch {
        throw new GameActionError("illegal_move");
      }

      const whiteTimeMs = game.turn === "w" ? remaining : game.whiteTimeMs;
      const blackTimeMs = game.turn === "b" ? remaining : game.blackTimeMs;
      const playedAt = new Date(now).toISOString();
      let saved: TournamentGame | null;
      try {
        saved = await this.persistence.saveMove({
          game,
          playerId,
          from: chessMove.from,
          to: chessMove.to,
          promotion: chessMove.promotion ?? null,
          san: chessMove.san,
          fen: active.chess.fen(),
          whiteTimeMs,
          blackTimeMs,
          nextTurn: active.chess.turn(),
          playedAt
        });
      } catch (error) {
        active.chess.undo();
        throw error;
      }
      if (!saved) {
        active.chess.undo();
        throw new GameActionError("stale_game_state");
      }

      active.game = { ...saved, roundNumber: game.roundNumber };
      const state = this.toState(active);
      this.broadcast(gameId, "game:move:accepted", {
        move: {
          from: chessMove.from,
          to: chessMove.to,
          promotion: chessMove.promotion ?? null,
          san: chessMove.san,
          ply: saved.ply
        },
        state
      });

      if (active.chess.isGameOver()) {
        await this.finishForChessResult(gameId, active.chess);
      }
      return this.toState(active);
    });
  }

  async resign(
    gameId: string,
    playerId: string,
    tournamentId?: string
  ): Promise<void> {
    await this.exclusive(gameId, async () => {
      const active = await this.loadActive(gameId, playerId, tournamentId);
      if (active.game.status !== "active") {
        throw new GameActionError("game_not_active");
      }
      const now = this.now();
      if (await this.finishIfTimedOut(active, now)) {
        throw new GameActionError("time_expired");
      }
      const result =
        playerId === active.game.whitePlayerId ? "black_win" : "white_win";
      const clocks = this.currentTimes(active.game, now);
      await this.finishLocked(
        active,
        result,
        "resignation",
        now,
        clocks.whiteTimeMs,
        clocks.blackTimeMs
      );
    });
  }

  async offerDraw(
    gameId: string,
    playerId: string,
    tournamentId?: string
  ): Promise<GameState> {
    return this.exclusive(gameId, async () => {
      const active = await this.loadActive(gameId, playerId, tournamentId);
      if (active.game.status !== "active") {
        throw new GameActionError("game_not_active");
      }
      if (await this.finishIfTimedOut(active, this.now())) {
        throw new GameActionError("time_expired");
      }
      const updated = await this.persistence.offerDraw(gameId, playerId);
      if (!updated) throw new GameActionError("draw_offer_unavailable");
      active.game = { ...updated, roundNumber: active.game.roundNumber };
      const state = this.toState(active);
      this.broadcast(gameId, "game:draw:offered", state);
      return state;
    });
  }

  async respondDraw(
    gameId: string,
    playerId: string,
    accept: boolean,
    tournamentId?: string
  ): Promise<GameState> {
    return this.exclusive(gameId, async () => {
      const active = await this.loadActive(gameId, playerId, tournamentId);
      if (active.game.status !== "active") {
        throw new GameActionError("game_not_active");
      }
      if (await this.finishIfTimedOut(active, this.now())) {
        throw new GameActionError("time_expired");
      }
      const updated = await this.persistence.respondDraw(gameId, playerId, accept);
      if (!updated) throw new GameActionError("draw_response_unavailable");
      active.game = { ...updated, roundNumber: active.game.roundNumber };
      if (accept) {
        this.activeGames.delete(gameId);
        const state = this.toState(active);
        this.broadcast(gameId, "game:result", state);
        return state;
      }
      const state = this.toState(active);
      this.broadcast(gameId, "game:draw:declined", state);
      return state;
    });
  }

  async applyAdminResult(game: TournamentGame): Promise<void> {
    const active = this.activeGames.get(game.id);
    if (active) {
      active.game = game;
      this.activeGames.delete(game.id);
    }
    const state = this.toState({
      game,
      chess: active?.chess ?? new Chess(game.fen ?? INITIAL_FEN)
    });
    this.broadcast(game.id, "game:result", state);
  }

  private async loadActive(
    gameId: string,
    playerId: string,
    tournamentId?: string
  ): Promise<ActiveGame> {
    let active = this.activeGames.get(gameId);
    if (!active) {
      const game = await this.persistence.getGame(gameId);
      if (!game) throw new GameActionError("game_not_found");
      this.assertParticipant(game, playerId);
      this.assertTournament(game, tournamentId);
      if (game.status !== "active") throw new GameActionError("game_not_active");
      active = {
        game,
        chess: this.replay(game, await this.persistence.listMoves(gameId))
      };
      this.activeGames.set(gameId, active);
    }
    this.assertParticipant(active.game, playerId);
    this.assertTournament(active.game, tournamentId);
    return active;
  }

  private async finishForChessResult(gameId: string, chess: Chess): Promise<void> {
    const active = this.activeGames.get(gameId);
    if (!active) return;
    const terminal = automaticGameResult(chess);
    if (terminal) {
      await this.finishLocked(
        active,
        terminal.result,
        terminal.reason,
        this.now()
      );
    }
  }

  private async finishTimeout(active: ActiveGame, at: number): Promise<void> {
    const flaggedColor: Color = active.game.turn;
    const flaggedTime = 0;
    const result = timeoutResult(active.chess, flaggedColor);
    const whiteTimeMs = flaggedColor === "w" ? flaggedTime : active.game.whiteTimeMs;
    const blackTimeMs = flaggedColor === "b" ? flaggedTime : active.game.blackTimeMs;
    await this.finishLocked(active, result, "timeout", at, whiteTimeMs, blackTimeMs);
  }

  private async finishIfTimedOut(active: ActiveGame, at: number): Promise<boolean> {
    if (active.game.status !== "active" || !active.game.turnStartedAt) return false;
    const clocks = this.currentTimes(active.game, at);
    if ((active.game.turn === "w" ? clocks.whiteTimeMs : clocks.blackTimeMs) > 0) {
      return false;
    }
    await this.finishTimeout(active, at);
    return true;
  }

  private currentTimes(
    game: TournamentGame,
    at: number
  ): { whiteTimeMs: number; blackTimeMs: number } {
    const elapsed =
      game.status === "active" && game.turnStartedAt
        ? Math.max(0, at - Date.parse(game.turnStartedAt))
        : 0;
    return {
      whiteTimeMs: Math.max(
        0,
        game.whiteTimeMs - (game.turn === "w" ? elapsed : 0)
      ),
      blackTimeMs: Math.max(
        0,
        game.blackTimeMs - (game.turn === "b" ? elapsed : 0)
      )
    };
  }

  private async finishLocked(
    active: ActiveGame,
    result: Exclude<GameResult, "bye">,
    reason: string,
    at: number,
    whiteTimeMs = active.game.whiteTimeMs,
    blackTimeMs = active.game.blackTimeMs
  ): Promise<boolean> {
    const finished = await this.persistence.finishGame({
      gameId: active.game.id,
      result,
      reason,
      whiteTimeMs,
      blackTimeMs,
      endedAt: new Date(at).toISOString()
    });
    if (!finished) return false;

    active.game = {
      ...active.game,
      status: "complete",
      result,
      resultReason: reason,
      whiteTimeMs,
      blackTimeMs,
      turnStartedAt: null,
      endedAt: new Date(at).toISOString()
    };
    this.activeGames.delete(active.game.id);
    this.lastClockBroadcast.delete(active.game.id);
    this.broadcast(active.game.id, "game:result", this.toState(active));
    return true;
  }

  private async tick(): Promise<void> {
    const active = [...this.activeGames.values()];
    for (const state of active) {
      await this.exclusive(state.game.id, async () => {
        const current = this.activeGames.get(state.game.id);
        if (!current || current.game.status !== "active") return;
        const game = current.game;
        const remaining =
          (game.turn === "w" ? game.whiteTimeMs : game.blackTimeMs) -
          Math.max(0, this.now() - Date.parse(game.turnStartedAt ?? ""));
        if (remaining <= 0) {
          await this.finishTimeout(current, this.now());
          return;
        }
        const now = this.now();
        if (now - (this.lastClockBroadcast.get(game.id) ?? 0) >= 1000) {
          this.lastClockBroadcast.set(game.id, now);
          this.broadcast(game.id, "game:clock", this.toState(current));
        }
      });
    }
  }

  private replay(game: TournamentGame, moves: GameMoveRecord[]): Chess {
    const chess = new Chess(INITIAL_FEN);
    for (const move of moves) {
      try {
        chess.move({
          from: move.from,
          to: move.to,
          ...(move.promotion ? { promotion: move.promotion } : {})
        });
      } catch (error) {
        throw new Error(`Cannot restore game ${game.id} at ply ${move.ply}`, {
          cause: error
        });
      }
    }
    if (moves.length !== game.ply || (game.fen && chess.fen() !== game.fen)) {
      throw new Error(`Persisted move history does not match game ${game.id}`);
    }
    return chess;
  }

  private toState(active: ActiveGame): GameState {
    const { game, chess } = active;
    const elapsed =
      game.status === "active" && game.turnStartedAt
        ? Math.max(0, this.now() - Date.parse(game.turnStartedAt))
        : 0;
    return {
      gameId: game.id,
      roundNumber: game.roundNumber,
      whitePlayerId: game.whitePlayerId,
      blackPlayerId: game.blackPlayerId,
      status: game.status,
      result: game.result,
      resultReason: game.resultReason,
      fen: game.fen ?? chess.fen(),
      turn: game.turn,
      whiteTimeMs: Math.max(0, game.whiteTimeMs - (game.turn === "w" ? elapsed : 0)),
      blackTimeMs: Math.max(0, game.blackTimeMs - (game.turn === "b" ? elapsed : 0)),
      whiteReady: game.whiteReadyAt !== null,
      blackReady: game.blackReadyAt !== null,
      scheduledAt: game.scheduledAt,
      drawOfferBy: game.drawOfferBy,
      ply: game.ply
    };
  }

  private assertParticipant(game: TournamentGame, playerId: string): void {
    if (
      game.blackPlayerId === null ||
      (game.whitePlayerId !== playerId && game.blackPlayerId !== playerId)
    ) {
      throw new GameActionError("not_a_game_participant");
    }
  }

  private assertTournament(
    game: TournamentGame,
    tournamentId: string | undefined
  ): void {
    if (tournamentId && game.tournamentId !== tournamentId) {
      throw new GameActionError("game_not_in_tournament");
    }
  }

  private async exclusive<T>(gameId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(gameId) ?? Promise.resolve();
    let release = (): void => {};
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.locks.set(gameId, current);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.locks.get(gameId) === current) this.locks.delete(gameId);
    }
  }
}

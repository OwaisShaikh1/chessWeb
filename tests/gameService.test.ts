import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import {
  automaticGameResult,
  GameActionError,
  GameService,
  timeoutResult
} from "../server/src/gameService.js";
import type {
  GameMoveRecord,
  GameResult,
  TournamentGame
} from "../server/src/tournamentTypes.js";

const startTime = 1_700_000_000_000;

function activeGame(overrides: Partial<TournamentGame> = {}): TournamentGame {
  return {
    id: "game-1",
    tournamentId: "00000000-0000-4000-8000-000000000001",
    roundId: "round-1",
    roundNumber: 1,
    whitePlayerId: "white-player",
    blackPlayerId: "black-player",
    status: "active",
    result: null,
    resultReason: null,
    fen: new Chess().fen(),
    ply: 0,
    turn: "w",
    whiteTimeMs: 600000,
    blackTimeMs: 600000,
    whiteReadyAt: new Date(startTime).toISOString(),
    blackReadyAt: new Date(startTime).toISOString(),
    startedAt: new Date(startTime).toISOString(),
    turnStartedAt: new Date(startTime).toISOString(),
    scheduledAt: null,
    drawOfferBy: null,
    endedAt: null,
    ...overrides
  };
}

class MemoryGamePersistence {
  game: TournamentGame;
  readonly moves: GameMoveRecord[] = [];

  constructor(game = activeGame()) {
    this.game = game;
  }

  async getGame(gameId: string) {
    return gameId === this.game.id ? { ...this.game } : null;
  }

  async listActiveGames() {
    return this.game.status === "active" ? [{ ...this.game }] : [];
  }

  async listMoves(gameId: string) {
    return gameId === this.game.id ? [...this.moves] : [];
  }

  async listMovesForActiveGames() {
    return new Map([[this.game.id, [...this.moves]]]);
  }

  async setReady(gameId: string, playerId: string, ready: boolean) {
    if (
      gameId !== this.game.id ||
      ![this.game.whitePlayerId, this.game.blackPlayerId].includes(playerId) ||
      !["scheduled", "ready"].includes(this.game.status)
    ) {
      return null;
    }
    const readyAt = new Date(startTime).toISOString();
    this.game = {
      ...this.game,
      whiteReadyAt:
        playerId === this.game.whitePlayerId
          ? ready
            ? this.game.whiteReadyAt ?? readyAt
            : null
          : this.game.whiteReadyAt,
      blackReadyAt:
        playerId === this.game.blackPlayerId
          ? ready
            ? this.game.blackReadyAt ?? readyAt
            : null
          : this.game.blackReadyAt
    };
    if (ready && this.game.whiteReadyAt && this.game.blackReadyAt) {
      this.game = {
        ...this.game,
        status: "active",
        startedAt: readyAt,
        turnStartedAt: readyAt
      };
    } else {
      this.game = {
        ...this.game,
        status:
          this.game.whiteReadyAt || this.game.blackReadyAt
            ? "ready"
            : "scheduled",
        startedAt: null,
        turnStartedAt: null
      };
    }
    return { ...this.game };
  }

  async saveMove(input: {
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
  }) {
    const saved: GameMoveRecord = {
      gameId: input.game.id,
      ply: input.game.ply + 1,
      from: input.from,
      to: input.to,
      promotion: input.promotion,
      san: input.san,
      fen: input.fen,
      whiteTimeMs: input.whiteTimeMs,
      blackTimeMs: input.blackTimeMs,
      playedAt: input.playedAt
    };
    this.moves.push(saved);
    this.game = {
      ...this.game,
      fen: input.fen,
      ply: saved.ply,
      turn: input.nextTurn,
      whiteTimeMs: input.whiteTimeMs,
      blackTimeMs: input.blackTimeMs,
      turnStartedAt: input.playedAt
    };
    return { ...this.game };
  }

  async finishGame(input: {
    gameId: string;
    result: Exclude<GameResult, "bye">;
    reason: string;
    whiteTimeMs: number;
    blackTimeMs: number;
    endedAt: string;
  }) {
    if (this.game.id !== input.gameId || this.game.status === "complete") {
      return false;
    }
    this.game = {
      ...this.game,
      status: "complete",
      result: input.result,
      resultReason: input.reason,
      whiteTimeMs: input.whiteTimeMs,
      blackTimeMs: input.blackTimeMs,
      turnStartedAt: null,
      endedAt: input.endedAt
    };
    return true;
  }

  async offerDraw(gameId: string, playerId: string) {
    if (this.game.id !== gameId || this.game.drawOfferBy) return null;
    this.game = { ...this.game, drawOfferBy: playerId };
    return { ...this.game };
  }

  async respondDraw(gameId: string, playerId: string, accept: boolean) {
    if (
      this.game.id !== gameId ||
      !this.game.drawOfferBy ||
      this.game.drawOfferBy === playerId
    ) {
      return null;
    }
    this.game = accept
      ? {
          ...this.game,
          status: "complete",
          result: "draw",
          resultReason: "draw_agreement",
          turnStartedAt: null
        }
      : { ...this.game, drawOfferBy: null };
    return { ...this.game };
  }
}

describe("authoritative game service", () => {
  it("rejects spectators, out-of-turn moves, and illegal moves", async () => {
    const persistence = new MemoryGamePersistence();
    const service = new GameService(persistence, () => {}, () => startTime);
    await service.restoreActiveGames();

    await expect(service.getState("game-1", "spectator")).rejects.toMatchObject({
      code: "not_a_game_participant"
    } satisfies Partial<GameActionError>);
    await expect(
      service.move("game-1", "black-player", "e7", "e5", null)
    ).rejects.toMatchObject({ code: "not_your_turn" });
    await expect(
      service.move("game-1", "white-player", "e2", "e5", null)
    ).rejects.toMatchObject({ code: "illegal_move" });
    expect(persistence.moves).toHaveLength(0);
  });

  it("saves legal moves and restores clocks and repetition history after restart", async () => {
    const persistence = new MemoryGamePersistence();
    let now = startTime + 2500;
    const service = new GameService(persistence, () => {}, () => now);
    await service.restoreActiveGames();

    const afterWhite = await service.move(
      "game-1",
      "white-player",
      "e2",
      "e4",
      null
    );
    expect(afterWhite.whiteTimeMs).toBe(597500);
    expect(persistence.moves[0].san).toBe("e4");
    expect(persistence.moves[0].whiteTimeMs).toBe(597500);

    now += 5000;
    const restarted = new GameService(persistence, () => {}, () => now);
    await restarted.restoreActiveGames();
    const restored = await restarted.getState("game-1", "black-player");
    expect(restored.fen).toBe(persistence.game.fen);
    expect(restored.ply).toBe(1);
    expect(restored.blackTimeMs).toBe(595000);
  });

  it("starts the white clock only after both participants are ready", async () => {
    const persistence = new MemoryGamePersistence(
      activeGame({
        status: "scheduled",
        whiteReadyAt: null,
        blackReadyAt: null,
        startedAt: null,
        turnStartedAt: null
      })
    );
    let now = startTime;
    const service = new GameService(persistence, () => {}, () => now);
    await service.setReady("game-1", "white-player", true);
    const waiting = await service.getState("game-1", "white-player");
    expect(waiting.status).toBe("ready");
    expect(waiting.whiteTimeMs).toBe(600000);
    expect(waiting.scheduledAt).toBeNull();

    await service.setReady("game-1", "black-player", true);
    now += 5000;
    const started = await service.getState("game-1", "white-player");
    expect(started.status).toBe("active");
    expect(started.whiteTimeMs).toBe(595000);
  });

  it("lets a player withdraw readiness while waiting, but not after the game starts", async () => {
    const persistence = new MemoryGamePersistence(
      activeGame({
        status: "scheduled",
        whiteReadyAt: null,
        blackReadyAt: null,
        startedAt: null,
        turnStartedAt: null
      })
    );
    const service = new GameService(persistence, () => {}, () => startTime);

    await service.setReady("game-1", "white-player", true);
    const withdrawn = await service.setReady(
      "game-1",
      "white-player",
      false
    );
    expect(withdrawn.status).toBe("scheduled");
    expect(withdrawn.whiteReady).toBe(false);
    expect(withdrawn.whiteTimeMs).toBe(600000);

    await service.setReady("game-1", "black-player", true);
    const started = await service.setReady(
      "game-1",
      "white-player",
      true
    );
    expect(started.status).toBe("active");
    expect(started.whiteReady).toBe(true);
    expect(started.blackReady).toBe(true);
    await expect(
      service.setReady("game-1", "white-player", false)
    ).rejects.toMatchObject({ code: "ready_change_unavailable" });
  });

  it("handles promotion choices as validated moves", async () => {
    const persistence = new MemoryGamePersistence();
    let now = startTime;
    const service = new GameService(persistence, () => {}, () => now);
    await service.restoreActiveGames();
    const line: Array<[string, string, string]> = [
      ["white-player", "b2", "b4"],
      ["black-player", "a7", "a5"],
      ["white-player", "b4", "b5"],
      ["black-player", "a8", "a7"],
      ["white-player", "b5", "b6"],
      ["black-player", "h7", "h6"],
      ["white-player", "b6", "a7"],
      ["black-player", "h6", "h5"]
    ];
    for (const [playerId, from, to] of line) {
      await service.move("game-1", playerId, from, to, null);
      now += 1;
    }
    const promoted = await service.move(
      "game-1",
      "white-player",
      "a7",
      "a8",
      "q"
    );
    expect(promoted.ply).toBe(9);
    expect(persistence.moves[8].promotion).toBe("q");
    expect(promoted.fen).toContain("Q");
  });

  it("times out a player when no browser sends another event", async () => {
    const persistence = new MemoryGamePersistence(
      activeGame({ whiteTimeMs: 100, turnStartedAt: new Date(startTime).toISOString() })
    );
    let now = startTime + 101;
    const service = new GameService(persistence, () => {}, () => now);
    await service.restoreActiveGames();
    service.startClockTicker();
    try {
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(persistence.game.status).toBe("complete");
      expect(persistence.game.result).toBe("black_win");
      expect(persistence.game.resultReason).toBe("timeout");
    } finally {
      service.stopClockTicker();
    }
  });

  it("supports resignation and agreed draws", async () => {
    const persistence = new MemoryGamePersistence();
    const service = new GameService(persistence, () => {}, () => startTime + 1000);
    await service.restoreActiveGames();
    await service.resign("game-1", "white-player");
    expect(persistence.game.result).toBe("black_win");
    expect(persistence.game.resultReason).toBe("resignation");

    const drawPersistence = new MemoryGamePersistence();
    const drawService = new GameService(drawPersistence, () => {}, () => startTime + 1000);
    await drawService.restoreActiveGames();
    await drawService.offerDraw("game-1", "white-player");
    const accepted = await drawService.respondDraw(
      "game-1",
      "black-player",
      true
    );
    expect(accepted.result).toBe("draw");
    expect(accepted.resultReason).toBe("draw_agreement");
  });
});

describe("automatic chess outcomes", () => {
  it("recognizes checkmate, stalemate, insufficient material, repetition, and 50 moves", () => {
    const mate = new Chess();
    mate.move("f3");
    mate.move("e5");
    mate.move("g4");
    mate.move("Qh4#");
    expect(automaticGameResult(mate)).toEqual({
      result: "black_win",
      reason: "checkmate"
    });

    const stalemate = new Chess("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1");
    expect(automaticGameResult(stalemate)).toEqual({
      result: "draw",
      reason: "stalemate"
    });

    const insufficient = new Chess("8/8/8/8/8/8/2k5/K7 w - - 0 1");
    expect(automaticGameResult(insufficient)).toEqual({
      result: "draw",
      reason: "insufficient_material"
    });
    expect(timeoutResult(insufficient, "w")).toBe("draw");

    const repetition = new Chess();
    for (let index = 0; index < 2; index += 1) {
      repetition.move("Nf3");
      repetition.move("Nf6");
      repetition.move("Ng1");
      repetition.move("Ng8");
    }
    expect(automaticGameResult(repetition)).toEqual({
      result: "draw",
      reason: "threefold_repetition"
    });

    const fiftyMoves = new Chess("8/8/8/8/8/2k5/R7/K7 w - - 100 51");
    expect(automaticGameResult(fiftyMoves)).toEqual({
      result: "draw",
      reason: "fifty_move_rule"
    });
  });
});

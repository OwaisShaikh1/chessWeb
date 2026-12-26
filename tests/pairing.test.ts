import { describe, expect, it } from "vitest";
import {
  assertNextRoundPublishable,
  calculateStandings,
  pairNextRound,
  TournamentRuleError
} from "../server/src/tournamentLogic.js";
import type {
  GameResult,
  TournamentGame,
  TournamentPlayer
} from "../server/src/tournamentTypes.js";

function makeGame(
  id: string,
  roundNumber: number,
  whitePlayerId: string,
  blackPlayerId: string | null,
  result: GameResult
): TournamentGame {
  return {
    id,
    tournamentId: "00000000-0000-4000-8000-000000000001",
    roundId: `round-${roundNumber}`,
    roundNumber,
    whitePlayerId,
    blackPlayerId,
    status: "complete",
    result,
    resultReason: result === "bye" ? "bye" : null,
    fen: null,
    ply: 0,
    turn: "w",
    whiteTimeMs: 600000,
    blackTimeMs: 600000,
    whiteReadyAt: null,
    blackReadyAt: null,
    startedAt: null,
    turnStartedAt: null,
    scheduledAt: null,
    drawOfferBy: null,
    endedAt: null
  };
}

function makePlayers(count: number): TournamentPlayer[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `p${index + 1}`,
    displayName: `Player ${index + 1}`,
    status: "approved",
    createdAt: new Date(0).toISOString(),
    accountDeleted: false
  }));
}

describe("Dutch Swiss pairings", () => {
  it("simulates 100 valid 15-player, 7-round tournaments", () => {
    for (let seed = 1; seed <= 100; seed += 1) {
      const players = makePlayers(15);
      const games: TournamentGame[] = [];
      const opponentPairs = new Set<string>();
      const byeRecipients = new Set<string>();
      let realGameCount = 0;

      for (let round = 1; round <= 7; round += 1) {
        const result = pairNextRound(players, games);
        expect(result.pairs).toHaveLength(7);
        expect(result.byes).toHaveLength(1);

        for (const pairing of result.pairs) {
          const key = [pairing.white, pairing.black].sort().join(":");
          expect(opponentPairs.has(key)).toBe(false);
          opponentPairs.add(key);
          const outcome = (seed * 13 + round * 7 + realGameCount * 3) % 3;
          const gameResult: GameResult =
            outcome === 0 ? "draw" : outcome === 1 ? "white_win" : "black_win";
          games.push(
            makeGame(
              `${seed}-${round}-${realGameCount}`,
              round,
              pairing.white,
              pairing.black,
              gameResult
            )
          );
          realGameCount += 1;
        }

        const bye = result.byes[0];
        expect(byeRecipients.has(bye)).toBe(false);
        byeRecipients.add(bye);
        games.push(makeGame(`${seed}-${round}-bye`, round, bye, null, "bye"));
      }

      expect(realGameCount).toBe(49);
      expect(opponentPairs.size).toBe(49);
      expect(byeRecipients.size).toBe(7);
    }
  });

  it("gives every player at most one bye in a seven-player event", () => {
    const players = makePlayers(7);
    const games: TournamentGame[] = [];
    const byes = new Set<string>();

    for (let round = 1; round <= 7; round += 1) {
      const result = pairNextRound(players, games);
      expect(result.pairs).toHaveLength(3);
      expect(result.byes).toHaveLength(1);
      expect(byes.has(result.byes[0])).toBe(false);
      byes.add(result.byes[0]);
      for (const pairing of result.pairs) {
        games.push(
          makeGame(
            `${round}-${pairing.white}`,
            round,
            pairing.white,
            pairing.black,
            "draw"
          )
        );
      }
      games.push(makeGame(`${round}-bye`, round, result.byes[0], null, "bye"));
    }

    expect(byes.size).toBe(7);
  });
});

describe("standings tie-breaks", () => {
  it("matches a hand-calculated points, Buchholz, Sonneborn-Berger, and wins example", () => {
    const players = makePlayers(4);
    const games = [
      makeGame("ab", 1, "p1", "p2", "white_win"),
      makeGame("ac", 1, "p1", "p3", "draw"),
      makeGame("bc", 1, "p2", "p3", "white_win"),
      makeGame("d-bye", 1, "p4", null, "bye")
    ];

    const standings = calculateStandings(players, games);
    const byPlayer = new Map(standings.map((standing) => [standing.playerId, standing]));

    expect(byPlayer.get("p1")).toMatchObject({
      points: 1.5,
      buchholz: 1.5,
      sonnebornBerger: 1.25,
      wins: 1,
      rank: 1
    });
    expect(byPlayer.get("p2")).toMatchObject({
      points: 1,
      buchholz: 2,
      sonnebornBerger: 0.5,
      wins: 1,
      rank: 2
    });
    expect(byPlayer.get("p3")).toMatchObject({
      points: 0.5,
      buchholz: 2.5,
      sonnebornBerger: 0.75,
      wins: 0,
      rank: 4
    });
    expect(byPlayer.get("p4")).toMatchObject({
      points: 1,
      buchholz: 0,
      sonnebornBerger: 0,
      wins: 0,
      rank: 3
    });
  });

  describe("round publication", () => {
    it("blocks publishing while any previous game lacks a result", () => {
      const unfinished = {
        ...makeGame("unfinished", 1, "p1", "p2", "draw"),
        status: "active" as const,
        result: null
      };
      expect(() => assertNextRoundPublishable(1, [unfinished])).toThrowError(
        expect.objectContaining({
          code: "previous_round_results_missing"
        }) satisfies Partial<TournamentRuleError>
      );
    });

    it("allows the next round only after all results are recorded", () => {
      expect(assertNextRoundPublishable(1, [makeGame("done", 1, "p1", "p2", "draw")])).toBe(2);
    });
  });
});

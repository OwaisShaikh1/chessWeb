import { pair } from "@echecs/swiss/dutch";
import type { CompletedRound, Game as SwissGame, Player as SwissPlayer } from "@echecs/swiss";
import type {
  ProposedPairing,
  TournamentGame,
  TournamentPlayer
} from "./tournamentTypes.js";

export class TournamentRuleError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "TournamentRuleError";
  }
}

export interface Standing {
  playerId: string;
  displayName: string;
  status: TournamentPlayer["status"];
  points: number;
  buchholz: number;
  sonnebornBerger: number;
  wins: number;
  rank: number;
}

function pointsFor(game: TournamentGame, playerId: string): number {
  if (game.result === "bye") {
    return game.whitePlayerId === playerId ? 1 : 0;
  }
  if (game.result === "white_win") {
    return game.whitePlayerId === playerId ? 1 : 0;
  }
  if (game.result === "black_win") {
    return game.blackPlayerId === playerId ? 1 : 0;
  }
  if (game.result === "draw") {
    return 0.5;
  }
  return 0;
}

export function calculateStandings(
  players: TournamentPlayer[],
  games: TournamentGame[]
): Standing[] {
  const totals = new Map<string, Omit<Standing, "rank">>(
    players.map((player) => [
      player.id,
      {
        playerId: player.id,
        displayName: player.displayName,
        status: player.status,
        points: 0,
        buchholz: 0,
        sonnebornBerger: 0,
        wins: 0
      }
    ])
  );

  for (const game of games) {
    if (game.status !== "complete" || !game.result) continue;
    const white = totals.get(game.whitePlayerId);
    if (!white) continue;
    const whitePoints = pointsFor(game, game.whitePlayerId);
    white.points += whitePoints;
    if (game.result === "white_win") white.wins += 1;

    if (game.blackPlayerId) {
      const black = totals.get(game.blackPlayerId);
      if (!black) continue;
      const blackPoints = pointsFor(game, game.blackPlayerId);
      black.points += blackPoints;
      if (game.result === "black_win") black.wins += 1;
    }
  }

  for (const game of games) {
    if (
      game.status !== "complete" ||
      !game.result ||
      !game.blackPlayerId
    ) {
      continue;
    }
    const white = totals.get(game.whitePlayerId);
    const black = totals.get(game.blackPlayerId);
    if (!white || !black) continue;
    const whitePoints = pointsFor(game, game.whitePlayerId);
    const blackPoints = pointsFor(game, game.blackPlayerId);
    white.buchholz += black.points;
    black.buchholz += white.points;
    white.sonnebornBerger += black.points * whitePoints;
    black.sonnebornBerger += white.points * blackPoints;
  }

  return [...totals.values()]
    .sort(
      (a, b) =>
        b.points - a.points ||
        b.buchholz - a.buchholz ||
        b.sonnebornBerger - a.sonnebornBerger ||
        b.wins - a.wins ||
        a.displayName.localeCompare(b.displayName)
    )
    .map((standing, index) => ({ ...standing, rank: index + 1 }));
}

function swissResult(game: TournamentGame): SwissGame | null {
  if (!game.result || !game.blackPlayerId) {
    if (game.result === "bye") {
      return {
        white: game.whitePlayerId,
        black: "",
        result: "white"
      };
    }
    return null;
  }

  if (game.result === "double_forfeit") {
    return {
      white: game.whitePlayerId,
      black: game.blackPlayerId,
      forfeit: "both",
      result: "none"
    };
  }

  const result =
    game.result === "white_win"
      ? "white"
      : game.result === "black_win"
        ? "black"
        : "draw";
  if (game.resultReason === "white_forfeit") {
    return {
      white: game.whitePlayerId,
      black: game.blackPlayerId,
      forfeit: "white",
      result: "black"
    };
  }
  if (game.resultReason === "black_forfeit") {
    return {
      white: game.whitePlayerId,
      black: game.blackPlayerId,
      forfeit: "black",
      result: "white"
    };
  }
  return {
    white: game.whitePlayerId,
    black: game.blackPlayerId,
    result
  };
}

export function assertNextRoundPublishable(
  publishedRoundCount: number,
  games: TournamentGame[]
): number {
  if (games.some((game) => game.status !== "complete" || !game.result)) {
    throw new TournamentRuleError("previous_round_results_missing");
  }
  const nextRound = publishedRoundCount + 1;
  if (nextRound > 7) {
    throw new TournamentRuleError("all_rounds_published");
  }
  return nextRound;
}

export function pairNextRound(
  players: TournamentPlayer[],
  games: TournamentGame[]
): { pairs: ProposedPairing[]; byes: string[] } {
  const activePlayers = players.filter((player) => player.status === "approved");
  if (activePlayers.length < 7 || activePlayers.length > 15) {
    throw new Error("The tournament needs between 7 and 15 approved players.");
  }

  const completedGames = games.filter(
    (game) => game.status === "complete" && game.result
  );
  const standings = calculateStandings(players, completedGames).filter(
    (standing) => standing.status === "approved"
  );
  const activeIds = new Set(activePlayers.map((player) => player.id));
  const swissPlayers: SwissPlayer[] = standings.map((standing, index) => ({
    id: standing.playerId,
    points: standing.points,
    rank: index + 1
  }));
  const roundNumbers = [...new Set(completedGames.map((game) => game.roundNumber))]
    .sort((a, b) => a - b);
  const completedRounds: CompletedRound[] = roundNumbers.map((roundNumber) => {
    const roundGames = completedGames.filter(
      (game) =>
        game.roundNumber === roundNumber &&
        activeIds.has(game.whitePlayerId) &&
        (game.blackPlayerId === null || activeIds.has(game.blackPlayerId))
    );
    return {
      byes: roundGames
        .filter((game) => game.result === "bye")
        .map((game) => ({ kind: "pairing" as const, player: game.whitePlayerId })),
      games: roundGames
      .filter(
        (game) =>
          game.blackPlayerId !== null
      )
      .map(swissResult)
      .filter((game): game is SwissGame => game !== null)
    };
  });

  const result = pair(swissPlayers, completedRounds, { expectedRounds: 7 });
  const pairs = result.games.map(({ white, black }) => ({ white, black }));
  const byes = result.byes.map(({ player }) => player);

  const allPaired = [...pairs.flatMap(({ white, black }) => [white, black]), ...byes];
  if (
    allPaired.length !== activePlayers.length ||
    new Set(allPaired).size !== activePlayers.length ||
    allPaired.some((id) => !activeIds.has(id)) ||
    byes.length !== activePlayers.length % 2
  ) {
    throw new Error("Swiss pairing library returned an incomplete or invalid round.");
  }

  const priorOpponents = new Set(
    completedGames
      .filter((game) => game.blackPlayerId)
      .map((game) =>
        [game.whitePlayerId, game.blackPlayerId].sort().join(":")
      )
  );
  if (
    pairs.some(({ white, black }) =>
      priorOpponents.has([white, black].sort().join(":"))
    )
  ) {
    throw new Error("Swiss pairing library repeated an opponent.");
  }
  if (
    byes.some((playerId) =>
      completedGames.some(
        (game) => game.result === "bye" && game.whitePlayerId === playerId
      )
    )
  ) {
    throw new Error("Swiss pairing library repeated a bye.");
  }

  return { pairs, byes };
}

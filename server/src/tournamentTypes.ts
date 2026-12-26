export type GameStatus = "scheduled" | "ready" | "active" | "complete";

export type GameResult =
  | "white_win"
  | "draw"
  | "black_win"
  | "double_forfeit"
  | "bye";

export interface TournamentPlayer {
  id: string;
  displayName: string;
  status: "pending" | "approved" | "withdrawn";
  createdAt: string;
  accountDeleted: boolean;
}

export interface TournamentGame {
  id: string;
  tournamentId: string;
  roundId: string;
  roundNumber: number;
  whitePlayerId: string;
  blackPlayerId: string | null;
  status: GameStatus;
  result: GameResult | null;
  resultReason: string | null;
  fen: string | null;
  ply: number;
  turn: "w" | "b";
  whiteTimeMs: number;
  blackTimeMs: number;
  whiteReadyAt: string | null;
  blackReadyAt: string | null;
  startedAt: string | null;
  turnStartedAt: string | null;
  scheduledAt: string | null;
  drawOfferBy: string | null;
  endedAt: string | null;
}

export interface GameMoveRecord {
  gameId: string;
  ply: number;
  from: string;
  to: string;
  promotion: string | null;
  san: string;
  fen: string;
  whiteTimeMs: number;
  blackTimeMs: number;
  playedAt: string;
}

export interface ScheduleProposal {
  id: string;
  gameId: string;
  proposerId: string | null;
  proposedAt: string;
  status: "pending" | "accepted" | "countered" | "rejected";
  createdAt: string;
}

export interface ProposedPairing {
  white: string;
  black: string;
}

export interface ScheduleProposalInput {
  gameId: string;
  proposedAt: string;
  proposerId: string;
}

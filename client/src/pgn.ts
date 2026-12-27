import { Chess } from "chess.js";

export interface ReviewMove {
  from: string;
  to: string;
  promotion: string | null;
}

interface GameDetails {
  roundNumber: number;
  whiteName: string;
  blackName: string;
  result: string | null;
  resultReason: string | null;
}

const RESULT_CODES: Record<string, string> = {
  white_win: "1-0",
  black_win: "0-1",
  draw: "1/2-1/2"
};

export function buildGame(moves: ReviewMove[], details: GameDetails) {
  const chess = new Chess();
  for (const move of moves) {
    chess.move({ from: move.from, to: move.to, promotion: move.promotion ?? undefined });
  }
  chess.setHeader("Event", "Friends Chess Championship");
  chess.setHeader("Round", String(details.roundNumber));
  chess.setHeader("White", details.whiteName);
  chess.setHeader("Black", details.blackName);
  // PGN has no code for a double forfeit, so it is marked "*"
  chess.setHeader("Result", RESULT_CODES[details.result ?? ""] ?? "*");
  if (details.resultReason) {
    chess.setHeader("Termination", details.resultReason.replaceAll("_", " "));
  }
  return { pgn: chess.pgn(), history: chess.history({ verbose: true }) };
}

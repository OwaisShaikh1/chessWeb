export type GameOutcomeTone = "win" | "loss" | "draw" | "neutral";

export interface GameOutcome {
  label: string;
  tone: GameOutcomeTone;
}

export function getGameOutcome(
  result: string | null,
  playerColor: "w" | "b"
): GameOutcome {
  switch (result) {
    case "white_win":
      return playerColor === "w"
        ? { label: "You win!", tone: "win" }
        : { label: "You lose", tone: "loss" };
    case "black_win":
      return playerColor === "b"
        ? { label: "You win!", tone: "win" }
        : { label: "You lose", tone: "loss" };
    case "draw":
      return { label: "Draw", tone: "draw" };
    case "double_forfeit":
      return { label: "Double forfeit", tone: "neutral" };
    default:
      return { label: "Game over", tone: "neutral" };
  }
}

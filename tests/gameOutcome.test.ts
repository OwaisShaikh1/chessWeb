import { describe, expect, it } from "vitest";
import { getGameOutcome } from "../client/src/gameOutcome.js";

describe("game result popup outcome", () => {
  it("reports wins and losses from each player's color", () => {
    expect(getGameOutcome("white_win", "w")).toEqual({
      label: "You win!",
      tone: "win"
    });
    expect(getGameOutcome("white_win", "b")).toEqual({
      label: "You lose",
      tone: "loss"
    });
    expect(getGameOutcome("black_win", "b")).toEqual({
      label: "You win!",
      tone: "win"
    });
    expect(getGameOutcome("black_win", "w")).toEqual({
      label: "You lose",
      tone: "loss"
    });
  });

  it("reports draws and results without a single winner", () => {
    expect(getGameOutcome("draw", "w")).toEqual({
      label: "Draw",
      tone: "draw"
    });
    expect(getGameOutcome("double_forfeit", "b")).toEqual({
      label: "Double forfeit",
      tone: "neutral"
    });
  });
});

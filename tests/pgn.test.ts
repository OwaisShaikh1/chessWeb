import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import { buildGame } from "../client/src/pgn";

const details = { roundNumber: 2, whiteName: "Asha", blackName: "Ben", result: "black_win", resultReason: "checkmate" };
const move = (from: string, to: string) => ({ from, to, promotion: null });

describe("PGN export", () => {
  it("records players, result and moves in a PGN that can be read back", () => {
    const { pgn, history } = buildGame(
      [move("f2", "f3"), move("e7", "e5"), move("g2", "g4"), move("d8", "h4")],
      details
    );
    expect(pgn).toContain('[White "Asha"]');
    expect(pgn).toContain('[Result "0-1"]');
    expect(pgn).toContain("1. f3 e5 2. g4 Qh4# 0-1");
    expect(history).toHaveLength(4);
    const loaded = new Chess();
    loaded.loadPgn(pgn);
    expect(loaded.isCheckmate()).toBe(true);
  });

  it("handles a forfeit with no moves", () => {
    const { history, pgn } = buildGame([], { ...details, result: "double_forfeit" });
    expect(history).toHaveLength(0);
    expect(pgn).toContain('[Result "*"]');
  });
});

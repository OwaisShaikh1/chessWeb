import jwt from "jsonwebtoken";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../server/src/app";
import { GameActionError } from "../server/src/gameService";

const secret = "test-secret-test-secret-test-secret";
const tournamentId = "11111111-1111-4111-8111-111111111111";
const gameId = "22222222-2222-4222-8222-222222222222";

function movesRequest(status: string, gameTournament = tournamentId) {
  const app = createApp({
    repository: {} as never,
    config: { jwtSecret: secret } as never,
    tournamentRepository: {
      getGame: async () => ({ id: gameId, status, tournamentId: gameTournament }),
      listMoves: async () => []
    } as never,
    // Stands in for the participant check: this caller did not play the game
    gameService: {
      getState: async () => {
        throw new GameActionError("not_a_game_participant");
      }
    } as never
  });
  const token = jwt.sign(
    { sub: "33333333-3333-4333-8333-333333333333", role: "player", tournamentId },
    secret
  );
  return request(app).get(`/api/games/${gameId}/moves`).set("Authorization", `Bearer ${token}`);
}

describe("move history access", () => {
  it("lets other players in the tournament read a finished game", async () => {
    expect((await movesRequest("complete")).status).toBe(200);
  });

  it("keeps unfinished games and other tournaments private", async () => {
    expect((await movesRequest("active")).status).not.toBe(200);
    expect((await movesRequest("complete", "44444444-4444-4444-8444-444444444444")).status).not.toBe(200);
  });
});

import bcrypt from "bcryptjs";
import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../server/src/app.js";
import type {
  PlayerRecord,
  PlayerRepository,
  StartTournamentResult
} from "../server/src/types.js";

class MemoryPlayerRepository implements PlayerRepository {
  readonly players: PlayerRecord[] = [];
  private tournamentStarted = false;

  async registerPlayer(
    displayName: string,
    normalizedName: string,
    passwordHash: string
  ): Promise<PlayerRecord> {
    if (this.tournamentStarted) {
      throw new Error("registration_closed");
    }
    if (this.players.some((player) => player.normalizedName === normalizedName)) {
      const error = new Error("duplicate") as Error & { code: string };
      error.code = "23505";
      throw error;
    }
    const player: PlayerRecord = {
      id: crypto.randomUUID(),
      displayName,
      normalizedName,
      passwordHash,
      status: "pending",
      createdAt: new Date().toISOString()
    };
    this.players.push(player);
    return player;
  }

  async findPlayerByName(name: string): Promise<PlayerRecord | null> {
    return this.players.find((player) => player.normalizedName === name) ?? null;
  }

  async listPlayers(): Promise<PlayerRecord[]> {
    return this.players;
  }

  async approvePlayer(id: string): Promise<PlayerRecord | null> {
    if (this.tournamentStarted) {
      return null;
    }
    if (this.players.filter((player) => player.status === "approved").length >= 15) {
      return null;
    }
    const player = this.players.find(
      (candidate) => candidate.id === id && candidate.status === "pending"
    );
    if (!player) {
      return null;
    }
    player.status = "approved";
    return player;
  }

  async startTournament(): Promise<StartTournamentResult> {
    if (this.tournamentStarted) {
      return "already_started";
    }
    const approvedCount = this.players.filter(
      (player) => player.status === "approved"
    ).length;
    if (approvedCount < 7) {
      return "not_enough_approved";
    }
    if (approvedCount > 15) {
      return "max_players_exceeded";
    }
    this.tournamentStarted = true;
    return "started";
  }
}

describe("registration and admin approval", () => {
  const repository = new MemoryPlayerRepository();
  let app: ReturnType<typeof createApp>;
  let adminToken = "";
  const config = {
    jwtSecret: "test-secret-with-enough-randomness-for-signed-tokens",
    adminPasswordHash: "",
    playerPasswordHash: ""
  };

  beforeAll(async () => {
    config.adminPasswordHash = await bcrypt.hash("admin-password", 4);
    config.playerPasswordHash = await bcrypt.hash("shared-player-password", 4);
    app = createApp({ repository, config });
  });

  it("allows default-URL registration with the shared password and holds accounts for approval", async () => {
    const wrongPassword = await request(app).post("/api/auth/register").send({
      name: "Alice",
      password: "wrong-shared-password"
    });
    expect(wrongPassword.status).toBe(401);
    expect(wrongPassword.body.error).toBe("invalid_player_password");

    const registration = await request(app).post("/api/auth/register").send({
      name: "Alice",
      password: "shared-player-password"
    });
    expect(registration.status).toBe(201);
    expect(registration.body.player.status).toBe("pending");
    expect(repository.players[0].passwordHash).toBe(config.playerPasswordHash);

    const pendingLogin = await request(app).post("/api/auth/login").send({
      name: "alice",
      password: "shared-player-password"
    });
    expect(pendingLogin.status).toBe(403);
  });

  it("protects admin actions and allows starting with 7 through 15 approved players", async () => {
    const denied = await request(app).get("/api/admin/players");
    expect(denied.status).toBe(401);

    const adminLogin = await request(app).post("/api/admin/login").send({
      password: "admin-password"
    });
    expect(adminLogin.status).toBe(200);
    adminToken = adminLogin.body.token;

    const tooEarly = await request(app)
      .post("/api/admin/tournament/start")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(tooEarly.status).toBe(409);

    for (let index = 1; index < 15; index += 1) {
      await request(app).post("/api/auth/register").send({
        name: `Player ${index + 1}`,
        password: "shared-player-password"
      });
    }

    for (const player of repository.players.slice(0, 6)) {
      const approval = await request(app)
        .post(`/api/admin/players/${player.id}/approve`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(approval.status).toBe(200);
    }

    const sixApproved = await request(app)
      .post("/api/admin/tournament/start")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(sixApproved.status).toBe(409);

    const seventhApproval = await request(app)
      .post(`/api/admin/players/${repository.players[6].id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(seventhApproval.status).toBe(200);

    const started = await request(app)
      .post("/api/admin/tournament/start")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(started.status).toBe(200);
    expect(started.body.status).toBe("running");

    const playerLogin = await request(app).post("/api/auth/login").send({
      name: "alice",
      password: "shared-player-password"
    });
    expect(playerLogin.status).toBe(200);
    const playerCannotUseAdminApi = await request(app)
      .get("/api/admin/players")
      .set("Authorization", `Bearer ${playerLogin.body.token}`);
    expect(playerCannotUseAdminApi.status).toBe(401);

    const repeated = await request(app)
      .post("/api/admin/tournament/start")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(repeated.status).toBe(409);
  });

  it("does not allow more than 15 players to be approved", async () => {
    const limitedRepository = new MemoryPlayerRepository();
    const limitedApp = createApp({ repository: limitedRepository, config });
    const passwordHash = await bcrypt.hash("player-password", 4);
    const candidates = [];
    for (let index = 1; index <= 16; index += 1) {
      candidates.push(
        await limitedRepository.registerPlayer(
          `Player ${index}`,
          `player ${index}`,
          passwordHash
        )
      );
    }

    for (const player of candidates.slice(0, 15)) {
      const response = await request(limitedApp)
        .post(`/api/admin/players/${player.id}/approve`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(response.status).toBe(200);
    }
    const sixteenthApproval = await request(limitedApp)
      .post(`/api/admin/players/${candidates[15].id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(sixteenthApproval.status).toBe(409);
  });
});

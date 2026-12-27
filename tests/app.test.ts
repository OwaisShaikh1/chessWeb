import bcrypt from "bcryptjs";
import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../server/src/app.js";
import type {
  PlayerRecord,
  PlayerRepository,
  PublicPlayer,
  StartTournamentResult,
  TournamentRecord
} from "../server/src/types.js";
import type { TournamentStore } from "../server/src/tournamentRepository.js";

const firstTournamentId = "00000000-0000-4000-8000-000000000001";

class MemoryPlayerRepository implements PlayerRepository {
  readonly players: PlayerRecord[] = [];
  readonly memberships = new Map<string, PublicPlayer>();
  private readonly events = new Map<string, TournamentRecord>();

  constructor() {
    this.events.set(firstTournamentId, {
      id: firstTournamentId,
      name: "Test Tournament",
      status: "registration",
      createdAt: new Date().toISOString()
    });
  }

  async registerPlayer(
    tournamentId: string,
    displayName: string,
    normalizedName: string,
    passwordHash: string
  ): Promise<PublicPlayer> {
    const tournament = this.events.get(tournamentId);
    if (!tournament || tournament.status !== "registration") {
      throw new Error("registration_closed");
    }
    let account = this.players.find(
      (player) => player.normalizedName === normalizedName
    );
    if (account?.accountDeleted) {
      throw new Error("player_account_deleted");
    }
    if (!account) {
      account = {
        id: crypto.randomUUID(),
        displayName,
        normalizedName,
        passwordHash,
        createdAt: new Date().toISOString(),
        accountDeleted: false
      };
      this.players.push(account);
    }

    const key = `${tournamentId}:${account.id}`;
    if (this.memberships.has(key)) {
      throw new Error("already_registered_for_tournament");
    }
    const membership: PublicPlayer = {
      id: account.id,
      displayName: account.displayName,
      status: "pending",
      createdAt: new Date().toISOString(),
      accountDeleted: false
    };
    this.memberships.set(key, membership);
    return membership;
  }

  async findPlayerByName(name: string): Promise<PlayerRecord | null> {
    return this.players.find((player) => player.normalizedName === name) ?? null;
  }

  async getMembership(
    tournamentId: string,
    playerId: string
  ): Promise<PublicPlayer | null> {
    return this.memberships.get(`${tournamentId}:${playerId}`) ?? null;
  }

  event(id: string): TournamentRecord | undefined {
    return this.events.get(id);
  }

  addEvent(tournament: TournamentRecord): void {
    this.events.set(tournament.id, tournament);
  }

  listEvents(): TournamentRecord[] {
    return [...this.events.values()];
  }
}

function createMemoryTournamentStore(
  repository: MemoryPlayerRepository
): TournamentStore {
  return {
    async listTournaments() {
      return repository.listEvents();
    },
    async createTournament(name) {
      if (
        repository.listEvents().some(
          (tournament) => tournament.name.toLowerCase() === name.toLowerCase()
        )
      ) {
        const error = new Error("duplicate") as Error & { code: string };
        error.code = "23505";
        throw error;
      }
      const tournament: TournamentRecord = {
        id: crypto.randomUUID(),
        name,
        status: "registration",
        createdAt: new Date().toISOString()
      };
      repository.addEvent(tournament);
      return tournament;
    },
    async listPlayers(tournamentId) {
      const prefix = `${tournamentId}:`;
      return [...repository.memberships.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([, player]) => player);
    },
    async approvePlayer(tournamentId, playerId) {
      const tournament = repository.event(tournamentId);
      const player = repository.memberships.get(
        `${tournamentId}:${playerId}`
      );
      const approvedCount = (await this.listPlayers(tournamentId)).filter(
        (candidate) => candidate.status === "approved"
      ).length;
      if (
        tournament?.status !== "registration" ||
        !player ||
        player.status !== "pending" ||
        player.accountDeleted ||
        approvedCount >= 15
      ) {
        return null;
      }
      player.status = "approved";
      return player;
    },
    async startTournament(tournamentId): Promise<StartTournamentResult> {
      const tournament = repository.event(tournamentId);
      if (!tournament || tournament.status !== "registration") {
        return "already_started";
      }
      const count = (await this.listPlayers(tournamentId)).filter(
        (player) => player.status === "approved"
      ).length;
      if (count < 9) return "not_enough_approved";
      if (count > 15) return "max_players_exceeded";
      tournament.status = "running";
      return "started";
    },
    async endTournament(tournamentId) {
      const tournament = repository.event(tournamentId);
      if (!tournament || tournament.status === "complete") return false;
      tournament.status = "complete";
      return true;
    },
    async deletePlayer(playerId) {
      const account = repository.players.find((player) => player.id === playerId);
      if (!account) return false;
      account.accountDeleted = true;
      for (const membership of repository.memberships.values()) {
        if (membership.id === playerId) {
          membership.status = "withdrawn";
          membership.accountDeleted = true;
        }
      }
      return true;
    },
    async withdrawPlayer(tournamentId, playerId) {
      const player = repository.memberships.get(
        `${tournamentId}:${playerId}`
      );
      if (player?.status !== "approved") return null;
      player.status = "withdrawn";
      return player;
    },
    async reenrollPlayer(tournamentId, playerId) {
      const player = repository.memberships.get(
        `${tournamentId}:${playerId}`
      );
      const tournament = repository.event(tournamentId);
      if (
        !player ||
        player.status !== "withdrawn" ||
        player.accountDeleted ||
        tournament?.status === "complete"
      ) {
        return null;
      }
      player.status = "approved";
      return player;
    }
  } as TournamentStore;
}

describe("registration and admin tournament controls", () => {
  const repository = new MemoryPlayerRepository();
  const tournamentRepository = createMemoryTournamentStore(repository);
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
    app = createApp({ repository, tournamentRepository, config });
  });

  it("registers per tournament and holds player accounts for approval", async () => {
    const wrongPassword = await request(app).post("/api/auth/register").send({
      name: "Alice",
      password: "wrong-shared-password",
      tournamentId: firstTournamentId
    });
    expect(wrongPassword.status).toBe(401);
    expect(wrongPassword.body.error).toBe("invalid_player_password");

    const registration = await request(app).post("/api/auth/register").send({
      name: "Alice",
      password: "shared-player-password",
      tournamentId: firstTournamentId
    });
    expect(registration.status).toBe(201);
    expect(registration.body.player.status).toBe("pending");
    expect(repository.players[0].passwordHash).toBe(config.playerPasswordHash);

    const duplicateRegistration = await request(app)
      .post("/api/auth/register")
      .send({
        name: "Alice",
        password: "shared-player-password",
        tournamentId: firstTournamentId
      });
    expect(duplicateRegistration.status).toBe(409);
    expect(duplicateRegistration.body.error).toBe(
      "already_registered_for_tournament"
    );

    const pendingLogin = await request(app).post("/api/auth/login").send({
      name: "alice",
      password: "shared-player-password",
      tournamentId: firstTournamentId
    });
    expect(pendingLogin.status).toBe(403);
  });

  it("requires at least 9 approved players before starting a tournament", async () => {
    const denied = await request(app).get(
      `/api/admin/tournaments/${firstTournamentId}/players`
    );
    expect(denied.status).toBe(401);

    const adminLogin = await request(app).post("/api/admin/login").send({
      password: "admin-password"
    });
    expect(adminLogin.status).toBe(200);
    adminToken = adminLogin.body.token;

    const tooEarly = await request(app)
      .post(`/api/admin/tournaments/${firstTournamentId}/start`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(tooEarly.status).toBe(409);

    for (let index = 1; index <= 15; index += 1) {
      await request(app).post("/api/auth/register").send({
        name: `Player ${index + 1}`,
        password: "shared-player-password",
        tournamentId: firstTournamentId
      });
    }

    for (const player of repository.players.slice(0, 8)) {
      const approval = await request(app)
        .post(
          `/api/admin/tournaments/${firstTournamentId}/players/${player.id}/approve`
        )
        .set("Authorization", `Bearer ${adminToken}`);
      expect(approval.status).toBe(200);
    }

    const eightApproved = await request(app)
      .post(`/api/admin/tournaments/${firstTournamentId}/start`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(eightApproved.status).toBe(409);
    expect(eightApproved.body.error).toBe(
      "at_least_9_approved_players_required"
    );

    const ninthApproval = await request(app)
      .post(
        `/api/admin/tournaments/${firstTournamentId}/players/${repository.players[8].id}/approve`
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(ninthApproval.status).toBe(200);

    for (const player of repository.players.slice(9, 15)) {
      const approval = await request(app)
        .post(
          `/api/admin/tournaments/${firstTournamentId}/players/${player.id}/approve`
        )
        .set("Authorization", `Bearer ${adminToken}`);
      expect(approval.status).toBe(200);
    }

    const sixteenthApproval = await request(app)
      .post(
        `/api/admin/tournaments/${firstTournamentId}/players/${repository.players[15].id}/approve`
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(sixteenthApproval.status).toBe(409);

    const started = await request(app)
      .post(`/api/admin/tournaments/${firstTournamentId}/start`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(started.status).toBe(200);
    expect(started.body.status).toBe("running");

    const closedRegistration = await request(app)
      .post("/api/auth/register")
      .send({
        name: "New Challenger",
        password: "shared-player-password",
        tournamentId: firstTournamentId
      });
    expect(closedRegistration.status).toBe(409);
    expect(closedRegistration.body.error).toBe("registration_closed");

    const playerLogin = await request(app).post("/api/auth/login").send({
      name: "alice",
      password: "shared-player-password",
      tournamentId: firstTournamentId
    });
    expect(playerLogin.status).toBe(200);
    const playerCannotUseAdminApi = await request(app)
      .get(`/api/admin/tournaments/${firstTournamentId}/players`)
      .set("Authorization", `Bearer ${playerLogin.body.token}`);
    expect(playerCannotUseAdminApi.status).toBe(401);

    const repeated = await request(app)
      .post(`/api/admin/tournaments/${firstTournamentId}/start`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(repeated.status).toBe(409);
  });

  it("shares accounts between tournaments and disables deleted accounts without erasing history", async () => {
    const newTournament = await request(app)
      .post("/api/admin/tournaments")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ name: "Second Tournament" });
    expect(newTournament.status).toBe(201);
    const secondTournamentId = newTournament.body.tournament.id as string;

    const secondEnrollment = await request(app)
      .post("/api/auth/register")
      .send({
        name: "Alice",
        password: "shared-player-password",
        tournamentId: secondTournamentId
      });
    expect(secondEnrollment.status).toBe(201);
    expect(secondEnrollment.body.player.id).toBe(repository.players[0].id);
    expect(repository.memberships.size).toBe(17);

    const deleted = await request(app)
      .post(`/api/admin/players/${repository.players[0].id}/delete`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(deleted.status).toBe(200);
    expect(repository.players).toHaveLength(16);
    expect(repository.players[0].accountDeleted).toBe(true);
    expect(repository.memberships.get(`${firstTournamentId}:${repository.players[0].id}`)?.status)
      .toBe("withdrawn");
    expect(repository.memberships.get(`${secondTournamentId}:${repository.players[0].id}`)?.status)
      .toBe("withdrawn");

    const disabledLogin = await request(app).post("/api/auth/login").send({
      name: "Alice",
      password: "shared-player-password",
      tournamentId: secondTournamentId
    });
    expect(disabledLogin.status).toBe(403);
    expect(disabledLogin.body.error).toBe("player_account_deleted");
  });

  it("applies registration rate limits per forwarded client IP", async () => {
    const isolatedRepository = new MemoryPlayerRepository();
    const isolatedApp = createApp({
      repository: isolatedRepository,
      config
    });
    const makeRegistration = (ip: string) =>
      request(isolatedApp)
        .post("/api/auth/register")
        .set("X-Forwarded-For", ip)
        .send({
          name: "Same Name",
          password: "shared-player-password",
          tournamentId: firstTournamentId
        });

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const result = await makeRegistration("192.0.2.10");
      expect(result.status).not.toBe(429);
    }

    const limited = await makeRegistration("192.0.2.10");
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe("too_many_requests");

    const otherClient = await makeRegistration("192.0.2.11");
    expect(otherClient.status).toBe(409);
    expect(otherClient.body.error).toBe("already_registered_for_tournament");
  });
});

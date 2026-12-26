import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  PlayerRecord,
  PlayerRepository,
  PublicPlayer
} from "./types.js";

interface DatabaseAccount {
  id: string;
  display_name: string;
  normalized_name: string;
  password_hash: string;
  created_at: string;
  deleted_at: string | null;
}

interface DatabaseMembership {
  player_id: string;
  status: PublicPlayer["status"];
  created_at: string;
  players: {
    display_name: string;
    deleted_at: string | null;
  };
}

function fromDatabase(row: DatabaseAccount): PlayerRecord {
  return {
    id: row.id,
    displayName: row.display_name,
    normalizedName: row.normalized_name,
    passwordHash: row.password_hash,
    createdAt: row.created_at,
    accountDeleted: row.deleted_at !== null
  };
}

function fromMembership(row: DatabaseMembership): PublicPlayer {
  return {
    id: row.player_id,
    displayName: row.players.display_name,
    status: row.status,
    createdAt: row.created_at,
    accountDeleted: row.players.deleted_at !== null
  };
}

export class SupabasePlayerRepository implements PlayerRepository {
  constructor(private readonly client: SupabaseClient) {}

  async registerPlayer(
    tournamentId: string,
    displayName: string,
    normalizedName: string,
    passwordHash: string
  ): Promise<PublicPlayer> {
    const { data, error } = await this.client.rpc("register_player_for_tournament", {
      p_tournament_id: tournamentId,
      p_display_name: displayName,
      p_normalized_name: normalizedName,
      p_password_hash: passwordHash
    });

    if (error) {
      throw error;
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      throw new Error("Registration returned no player");
    }
    const registration = row as {
      player_id: string;
      display_name: string;
      status: PublicPlayer["status"];
      created_at: string;
      account_deleted: boolean;
    };
    return {
      id: registration.player_id,
      displayName: registration.display_name,
      status: registration.status,
      createdAt: registration.created_at,
      accountDeleted: registration.account_deleted
    };
  }

  async findPlayerByName(normalizedName: string): Promise<PlayerRecord | null> {
    const { data, error } = await this.client
      .from("players")
      .select("id, display_name, normalized_name, password_hash, created_at, deleted_at")
      .eq("normalized_name", normalizedName)
      .maybeSingle();

    if (error) {
      throw error;
    }
    return data ? fromDatabase(data as DatabaseAccount) : null;
  }

  async getMembership(
    tournamentId: string,
    playerId: string
  ): Promise<PublicPlayer | null> {
    const { data, error } = await this.client
      .from("tournament_players")
      .select("player_id, status, created_at, players!inner(display_name, deleted_at)")
      .eq("tournament_id", tournamentId)
      .eq("player_id", playerId)
      .maybeSingle();
    if (error) {
      throw error;
    }
    return data
      ? fromMembership(data as unknown as DatabaseMembership)
      : null;
  }
}

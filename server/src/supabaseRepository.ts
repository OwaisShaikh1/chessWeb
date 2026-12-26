import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  PlayerRecord,
  PlayerRepository,
  PlayerStatus,
  StartTournamentResult
} from "./types.js";

interface DatabasePlayer {
  id: string;
  display_name: string;
  normalized_name: string;
  password_hash: string;
  status: PlayerStatus;
  created_at: string;
}

function fromDatabase(row: DatabasePlayer): PlayerRecord {
  return {
    id: row.id,
    displayName: row.display_name,
    normalizedName: row.normalized_name,
    passwordHash: row.password_hash,
    status: row.status,
    createdAt: row.created_at
  };
}

export class SupabasePlayerRepository implements PlayerRepository {
  constructor(private readonly client: SupabaseClient) {}

  async registerPlayer(
    displayName: string,
    normalizedName: string,
    passwordHash: string
  ): Promise<PlayerRecord> {
    const { data, error } = await this.client.rpc("register_player", {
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
    return fromDatabase(row as DatabasePlayer);
  }

  async findPlayerByName(normalizedName: string): Promise<PlayerRecord | null> {
    const { data, error } = await this.client
      .from("players")
      .select("id, display_name, normalized_name, password_hash, status, created_at")
      .eq("normalized_name", normalizedName)
      .maybeSingle();

    if (error) {
      throw error;
    }
    return data ? fromDatabase(data as DatabasePlayer) : null;
  }

  async listPlayers(): Promise<PlayerRecord[]> {
    const { data, error } = await this.client
      .from("players")
      .select("id, display_name, normalized_name, password_hash, status, created_at")
      .order("created_at", { ascending: true });

    if (error) {
      throw error;
    }
    return (data ?? []).map((row) => fromDatabase(row as DatabasePlayer));
  }

  async approvePlayer(id: string): Promise<PlayerRecord | null> {
    const { data, error } = await this.client.rpc("approve_player", {
      p_player_id: id
    });

    if (error) {
      throw error;
    }
    const row = Array.isArray(data) ? data[0] : data;
    return row ? fromDatabase(row as DatabasePlayer) : null;
  }

  async startTournament(): Promise<StartTournamentResult> {
    const { data, error } = await this.client.rpc("start_tournament");
    if (error) {
      throw error;
    }
    if (
      data !== "started" &&
      data !== "not_enough_approved" &&
      data !== "max_players_exceeded" &&
      data !== "already_started"
    ) {
      throw new Error("Unexpected start_tournament response");
    }
    return data;
  }
}

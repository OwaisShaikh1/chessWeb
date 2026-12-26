import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  GameMoveRecord,
  GameResult,
  GameStatus,
  ProposedPairing,
  ScheduleProposal,
  TournamentGame,
  TournamentPlayer
} from "./tournamentTypes.js";

interface DatabasePlayer {
  id: string;
  display_name: string;
  status: TournamentPlayer["status"];
}

export interface TournamentRound {
  id: string;
  round_number: number;
  status: "published" | "complete";
  published_at: string;
}

interface DatabaseGame {
  id: string;
  round_id: string;
  white_player_id: string;
  black_player_id: string | null;
  status: GameStatus;
  result: GameResult | null;
  result_reason: string | null;
  fen: string | null;
  ply: number;
  turn: "w" | "b";
  white_time_ms: number;
  black_time_ms: number;
  white_ready_at: string | null;
  black_ready_at: string | null;
  started_at: string | null;
  turn_started_at: string | null;
  scheduled_at: string | null;
  draw_offer_by: string | null;
  ended_at: string | null;
}

interface DatabaseMove {
  game_id: string;
  ply: number;
  from_square: string;
  to_square: string;
  promotion: string | null;
  san: string;
  fen: string;
  white_time_ms: number;
  black_time_ms: number;
  played_at: string;
}

interface DatabaseScheduleProposal {
  id: string;
  game_id: string;
  proposer_id: string | null;
  proposed_at: string;
  status: ScheduleProposal["status"];
  created_at: string;
}

export interface TournamentStore {
  listPlayers(): Promise<TournamentPlayer[]>;
  listRounds(): Promise<TournamentRound[]>;
  listGames(): Promise<TournamentGame[]>;
  getGame(gameId: string): Promise<TournamentGame | null>;
  listMoves(gameId: string): Promise<GameMoveRecord[]>;
  listActiveGames(): Promise<TournamentGame[]>;
  listMovesForActiveGames(
    games: TournamentGame[]
  ): Promise<Map<string, GameMoveRecord[]>>;
  publishRound(
    roundNumber: number,
    pairs: ProposedPairing[],
    byes: string[]
  ): Promise<string>;
  setReady(
    gameId: string,
    playerId: string,
    ready: boolean
  ): Promise<TournamentGame | null>;
  saveMove(input: {
    game: TournamentGame;
    playerId: string;
    from: string;
    to: string;
    promotion: string | null;
    san: string;
    fen: string;
    whiteTimeMs: number;
    blackTimeMs: number;
    nextTurn: "w" | "b";
    playedAt: string;
  }): Promise<TournamentGame | null>;
  finishGame(input: {
    gameId: string;
    result: Exclude<GameResult, "bye">;
    reason: string;
    whiteTimeMs: number;
    blackTimeMs: number;
    endedAt: string;
  }): Promise<boolean>;
  offerDraw(gameId: string, playerId: string): Promise<TournamentGame | null>;
  respondDraw(
    gameId: string,
    playerId: string,
    accept: boolean
  ): Promise<TournamentGame | null>;
  overrideResult(
    gameId: string,
    result: Exclude<GameResult, "bye">
  ): Promise<TournamentGame | null>;
  proposeSchedule(
    gameId: string,
    playerId: string,
    proposedAt: string
  ): Promise<ScheduleProposal | null>;
  respondSchedule(
    proposalId: string,
    playerId: string,
    action: "accept" | "counter",
    counterAt: string | null
  ): Promise<ScheduleProposal | null>;
  setAdminSchedule(
    gameId: string,
    proposedAt: string
  ): Promise<TournamentGame | null>;
  listScheduleProposals(gameId: string): Promise<ScheduleProposal[]>;
  recordForfeit(
    gameId: string,
    result: Extract<GameResult, "white_win" | "black_win" | "double_forfeit">
  ): Promise<boolean>;
  withdrawPlayer(playerId: string): Promise<TournamentPlayer | null>;
}

function unwrapRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) {
    return (data[0] as T | undefined) ?? null;
  }
  return (data as T | null) ?? null;
}

function mapGame(row: DatabaseGame, roundNumber = 0): TournamentGame {
  return {
    id: row.id,
    roundId: row.round_id,
    roundNumber,
    whitePlayerId: row.white_player_id,
    blackPlayerId: row.black_player_id,
    status: row.status,
    result: row.result,
    resultReason: row.result_reason,
    fen: row.fen,
    ply: row.ply,
    turn: row.turn,
    whiteTimeMs: row.white_time_ms,
    blackTimeMs: row.black_time_ms,
    whiteReadyAt: row.white_ready_at,
    blackReadyAt: row.black_ready_at,
    startedAt: row.started_at,
    turnStartedAt: row.turn_started_at,
    scheduledAt: row.scheduled_at,
    drawOfferBy: row.draw_offer_by,
    endedAt: row.ended_at
  };
}

function mapMove(row: DatabaseMove): GameMoveRecord {
  return {
    gameId: row.game_id,
    ply: row.ply,
    from: row.from_square,
    to: row.to_square,
    promotion: row.promotion,
    san: row.san,
    fen: row.fen,
    whiteTimeMs: row.white_time_ms,
    blackTimeMs: row.black_time_ms,
    playedAt: row.played_at
  };
}

function mapProposal(row: DatabaseScheduleProposal): ScheduleProposal {
  return {
    id: row.id,
    gameId: row.game_id,
    proposerId: row.proposer_id,
    proposedAt: row.proposed_at,
    status: row.status,
    createdAt: row.created_at
  };
}

export class SupabaseTournamentRepository implements TournamentStore {
  constructor(private readonly client: SupabaseClient) {}

  async listPlayers(): Promise<TournamentPlayer[]> {
    const { data, error } = await this.client
      .from("players")
      .select("id, display_name, status")
      .order("created_at", { ascending: true });
    if (error) throw error;
    return ((data ?? []) as DatabasePlayer[]).map((row) => ({
      id: row.id,
      displayName: row.display_name,
      status: row.status
    }));
  }

  async listRounds(): Promise<TournamentRound[]> {
    const { data, error } = await this.client
      .from("rounds")
      .select("id, round_number, status, published_at")
      .order("round_number", { ascending: true });
    if (error) throw error;
    return (data ?? []) as TournamentRound[];
  }

  async listGames(): Promise<TournamentGame[]> {
    const [rounds, gameRows] = await Promise.all([
      this.listRounds(),
      this.client.from("games").select("*").order("created_at", { ascending: true })
    ]);
    if (gameRows.error) throw gameRows.error;
    const roundNumbers = new Map(rounds.map((round) => [round.id, round.round_number]));
    return ((gameRows.data ?? []) as DatabaseGame[]).map((row) =>
      mapGame(row, roundNumbers.get(row.round_id) ?? 0)
    );
  }

  async getGame(gameId: string): Promise<TournamentGame | null> {
    const { data, error } = await this.client
      .from("games")
      .select("*")
      .eq("id", gameId)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const { data: round, error: roundError } = await this.client
      .from("rounds")
      .select("round_number")
      .eq("id", (data as DatabaseGame).round_id)
      .single();
    if (roundError) throw roundError;
    return mapGame(data as DatabaseGame, (round as { round_number: number }).round_number);
  }

  async listMoves(gameId: string): Promise<GameMoveRecord[]> {
    const { data, error } = await this.client
      .from("game_moves")
      .select("*")
      .eq("game_id", gameId)
      .order("ply", { ascending: true });
    if (error) throw error;
    return ((data ?? []) as DatabaseMove[]).map(mapMove);
  }

  async listActiveGames(): Promise<TournamentGame[]> {
    const { data, error } = await this.client
      .from("games")
      .select("*")
      .eq("status", "active");
    if (error) throw error;
    const rows = (data ?? []) as DatabaseGame[];
    return Promise.all(
      rows.map(async (row) => {
        const { data: round, error: roundError } = await this.client
          .from("rounds")
          .select("round_number")
          .eq("id", row.round_id)
          .single();
        if (roundError) throw roundError;
        return mapGame(row, (round as { round_number: number }).round_number);
      })
    );
  }

  async listMovesForActiveGames(
    games: TournamentGame[]
  ): Promise<Map<string, GameMoveRecord[]>> {
    const entries = await Promise.all(
      games.map(async (game) => [game.id, await this.listMoves(game.id)] as const)
    );
    return new Map(entries);
  }

  async publishRound(
    roundNumber: number,
    pairs: ProposedPairing[],
    byes: string[]
  ): Promise<string> {
    const { data, error } = await this.client.rpc("publish_round", {
      p_round_number: roundNumber,
      p_pairs: pairs,
      p_byes: byes
    });
    if (error) throw error;
    if (typeof data !== "string") throw new Error("Round publication returned no id");
    return data;
  }

  async setReady(
    gameId: string,
    playerId: string,
    ready: boolean
  ): Promise<TournamentGame | null> {
    const { data, error } = await this.client.rpc("set_game_ready", {
      p_game_id: gameId,
      p_player_id: playerId,
      p_ready: ready
    });
    if (error) throw error;
    const row = unwrapRow<DatabaseGame>(data);
    return row ? mapGame(row) : null;
  }

  async saveMove(input: {
    game: TournamentGame;
    playerId: string;
    from: string;
    to: string;
    promotion: string | null;
    san: string;
    fen: string;
    whiteTimeMs: number;
    blackTimeMs: number;
    nextTurn: "w" | "b";
    playedAt: string;
  }): Promise<TournamentGame | null> {
    const { data, error } = await this.client.rpc("apply_game_move", {
      p_game_id: input.game.id,
      p_player_id: input.playerId,
      p_expected_ply: input.game.ply,
      p_from_square: input.from,
      p_to_square: input.to,
      p_promotion: input.promotion,
      p_san: input.san,
      p_fen: input.fen,
      p_white_time_ms: input.whiteTimeMs,
      p_black_time_ms: input.blackTimeMs,
      p_next_turn: input.nextTurn,
      p_played_at: input.playedAt
    });
    if (error) throw error;
    const row = unwrapRow<DatabaseGame>(data);
    return row ? mapGame(row, input.game.roundNumber) : null;
  }

  async finishGame(input: {
    gameId: string;
    result: Exclude<GameResult, "bye">;
    reason: string;
    whiteTimeMs: number;
    blackTimeMs: number;
    endedAt: string;
  }): Promise<boolean> {
    const { data, error } = await this.client.rpc("finish_game", {
      p_game_id: input.gameId,
      p_result: input.result,
      p_reason: input.reason,
      p_white_time_ms: input.whiteTimeMs,
      p_black_time_ms: input.blackTimeMs,
      p_ended_at: input.endedAt
    });
    if (error) throw error;
    return data === true;
  }

  async offerDraw(gameId: string, playerId: string): Promise<TournamentGame | null> {
    const { data, error } = await this.client.rpc("offer_game_draw", {
      p_game_id: gameId,
      p_player_id: playerId
    });
    if (error) throw error;
    const row = unwrapRow<DatabaseGame>(data);
    return row ? mapGame(row) : null;
  }

  async respondDraw(
    gameId: string,
    playerId: string,
    accept: boolean
  ): Promise<TournamentGame | null> {
    const { data, error } = await this.client.rpc("respond_game_draw", {
      p_game_id: gameId,
      p_player_id: playerId,
      p_accept: accept
    });
    if (error) throw error;
    const row = unwrapRow<DatabaseGame>(data);
    return row ? mapGame(row) : null;
  }

  async overrideResult(
    gameId: string,
    result: Exclude<GameResult, "bye">
  ): Promise<TournamentGame | null> {
    const { data, error } = await this.client.rpc("override_game_result", {
      p_game_id: gameId,
      p_result: result,
      p_reason: "admin_override"
    });
    if (error) throw error;
    const row = unwrapRow<DatabaseGame>(data);
    return row ? mapGame(row) : null;
  }

  async proposeSchedule(
    gameId: string,
    playerId: string,
    proposedAt: string
  ): Promise<ScheduleProposal | null> {
    const { data, error } = await this.client.rpc("propose_game_schedule", {
      p_game_id: gameId,
      p_player_id: playerId,
      p_proposed_at: proposedAt
    });
    if (error) throw error;
    const row = unwrapRow<DatabaseScheduleProposal>(data);
    return row ? mapProposal(row) : null;
  }

  async respondSchedule(
    proposalId: string,
    playerId: string,
    action: "accept" | "counter",
    counterAt: string | null
  ): Promise<ScheduleProposal | null> {
    const { data, error } = await this.client.rpc("respond_game_schedule", {
      p_proposal_id: proposalId,
      p_player_id: playerId,
      p_action: action,
      p_counter_at: counterAt
    });
    if (error) throw error;
    const row = unwrapRow<DatabaseScheduleProposal>(data);
    return row ? mapProposal(row) : null;
  }

  async setAdminSchedule(
    gameId: string,
    proposedAt: string
  ): Promise<TournamentGame | null> {
    const { data, error } = await this.client.rpc("admin_set_game_schedule", {
      p_game_id: gameId,
      p_proposed_at: proposedAt
    });
    if (error) throw error;
    const row = unwrapRow<DatabaseGame>(data);
    return row ? mapGame(row) : null;
  }

  async listScheduleProposals(gameId: string): Promise<ScheduleProposal[]> {
    const { data, error } = await this.client
      .from("schedule_proposals")
      .select("*")
      .eq("game_id", gameId)
      .order("created_at", { ascending: true });
    if (error) throw error;
    return ((data ?? []) as DatabaseScheduleProposal[]).map(mapProposal);
  }

  async recordForfeit(
    gameId: string,
    result: Extract<GameResult, "white_win" | "black_win" | "double_forfeit">
  ): Promise<boolean> {
    const { data, error } = await this.client.rpc("record_game_forfeit", {
      p_game_id: gameId,
      p_result: result
    });
    if (error) throw error;
    return data === true;
  }

  async withdrawPlayer(playerId: string): Promise<TournamentPlayer | null> {
    const { data, error } = await this.client.rpc("withdraw_player", {
      p_player_id: playerId
    });
    if (error) throw error;
    const row = unwrapRow<DatabasePlayer>(data);
    return row
      ? { id: row.id, displayName: row.display_name, status: row.status }
      : null;
  }
}

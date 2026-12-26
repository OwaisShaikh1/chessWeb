export type PlayerStatus = "pending" | "approved" | "withdrawn";
export type TournamentStatus = "registration" | "running" | "complete";

export interface PlayerRecord {
  id: string;
  displayName: string;
  normalizedName: string;
  passwordHash: string;
  createdAt: string;
  accountDeleted: boolean;
}

export interface PublicPlayer {
  id: string;
  displayName: string;
  status: PlayerStatus;
  createdAt: string;
  accountDeleted: boolean;
}

export interface TournamentRecord {
  id: string;
  name: string;
  status: TournamentStatus;
  createdAt: string;
}

export type StartTournamentResult =
  | "started"
  | "not_enough_approved"
  | "max_players_exceeded"
  | "already_started";

export interface PlayerRepository {
  registerPlayer(
    tournamentId: string,
    displayName: string,
    normalizedName: string,
    passwordHash: string
  ): Promise<PublicPlayer>;
  findPlayerByName(normalizedName: string): Promise<PlayerRecord | null>;
  getMembership(
    tournamentId: string,
    playerId: string
  ): Promise<PublicPlayer | null>;
}

export interface AppConfig {
  jwtSecret: string;
  adminPasswordHash: string;
  playerPasswordHash: string;
}

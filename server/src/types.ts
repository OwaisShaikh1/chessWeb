export type PlayerStatus = "pending" | "approved" | "withdrawn";

export interface PlayerRecord {
  id: string;
  displayName: string;
  normalizedName: string;
  passwordHash: string;
  status: PlayerStatus;
  createdAt: string;
}

export interface PublicPlayer {
  id: string;
  displayName: string;
  status: PlayerStatus;
  createdAt: string;
}

export type StartTournamentResult =
  | "started"
  | "not_enough_approved"
  | "max_players_exceeded"
  | "already_started";

export interface PlayerRepository {
  registerPlayer(
    displayName: string,
    normalizedName: string,
    passwordHash: string
  ): Promise<PlayerRecord>;
  findPlayerByName(normalizedName: string): Promise<PlayerRecord | null>;
  listPlayers(): Promise<PlayerRecord[]>;
  approvePlayer(id: string): Promise<PlayerRecord | null>;
  startTournament(): Promise<StartTournamentResult>;
}

export interface AppConfig {
  jwtSecret: string;
  adminPasswordHash: string;
  playerPasswordHash: string;
}

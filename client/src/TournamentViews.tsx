import { useEffect, useState, type FormEvent } from "react";
import { GameReview } from "./GameReview";
import { io } from "socket.io-client";
import { request } from "./api";

export interface Player {
  id: string;
  displayName: string;
  status: "pending" | "approved" | "withdrawn";
  createdAt: string;
  accountDeleted: boolean;
}

export interface Tournament {
  id: string;
  name: string;
  status: "registration" | "running" | "complete";
  createdAt: string;
}

export interface RoundGame {
  id: string;
  whitePlayerId: string;
  whiteName: string;
  blackPlayerId: string | null;
  blackName: string | null;
  status: "scheduled" | "ready" | "active" | "complete";
  result: string | null;
  resultReason: string | null;
  scheduledAt: string | null;
}

interface Round {
  roundNumber: number;
  status: "published" | "complete";
  publishedAt: string;
  games: RoundGame[];
}

interface Standing {
  playerId: string;
  displayName: string;
  status: string;
  points: number;
  buchholz: number;
  sonnebornBerger: number;
  wins: number;
  rank: number;
}

interface RoundsResponse {
  rounds: Round[];
}

interface StandingsResponse {
  standings: Standing[];
}

function localDate(value: string | null): string {
  return value ? new Date(value).toLocaleString() : "Time not agreed";
}

function toUtc(localValue: string): string | null {
  const date = new Date(localValue);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function useRounds(tournamentId: string) {
  const [rounds, setRounds] = useState<Round[]>([]);
  const [error, setError] = useState("");

  async function refreshRounds() {
    if (!tournamentId) {
      setRounds([]);
      return;
    }
    try {
      const response = await request<RoundsResponse>(
        `/api/tournaments/${tournamentId}/rounds`
      );
      setRounds(response.rounds);
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not load rounds.");
    }
  }

  useEffect(() => {
    void refreshRounds();
  }, [tournamentId]);

  return { rounds, error, refreshRounds, setError };
}

interface SchedulePanelProps {
  game: RoundGame;
  token: string;
  playerId: string;
}

interface Proposal {
  id: string;
  gameId: string;
  proposerId: string | null;
  proposedAt: string;
  status: string;
}

export function SchedulePanel({ game, token, playerId }: SchedulePanelProps) {
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [localTime, setLocalTime] = useState("");
  const [counterTimes, setCounterTimes] = useState<Record<string, string>>({});
  const [error, setError] = useState("");

  async function reload() {
    try {
      const result = await request<{
        proposals: Proposal[];
      }>(`/api/games/${game.id}/schedule`, { token });
      setProposals(result.proposals);
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not load schedule.");
    }
  }

  useEffect(() => {
    void reload();
  }, [game.id, token]);

  async function propose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const proposedAt = toUtc(localTime);
    if (!proposedAt) {
      setError("Choose a valid date and time.");
      return;
    }
    try {
      await request(`/api/games/${game.id}/schedule/propose`, {
        method: "POST",
        token,
        body: { proposedAt }
      });
      setLocalTime("");
      await reload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not propose time.");
    }
  }

  async function respond(proposalId: string, action: "accept" | "counter") {
    const proposedAt =
      action === "counter" ? toUtc(counterTimes[proposalId] ?? "") : null;
    if (action === "counter" && !proposedAt) {
      setError("Choose a valid counter time.");
      return;
    }
    try {
      await request(`/api/games/${game.id}/schedule/${proposalId}/respond`, {
        method: "POST",
        token,
        body: {
          action,
          ...(proposedAt ? { proposedAt } : {})
        }
      });
      await reload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not respond.");
    }
  }

  if (game.status === "complete") return null;
  const pending = proposals.filter((proposal) => proposal.status === "pending");

  return (
    <div className="schedule-panel">
      <p className="schedule-time">Agreed: {localDate(game.scheduledAt)}</p>
      {!game.scheduledAt && (
        <>
          <form className="schedule-form" onSubmit={(event) => void propose(event)}>
            <label>
              Propose local time
              <input
                type="datetime-local"
                value={localTime}
                onChange={(event) => setLocalTime(event.target.value)}
                required
              />
            </label>
            <button className="secondary-button" type="submit">Propose</button>
          </form>
          {pending.map((proposal) => (
            <div className="proposal" key={proposal.id}>
              <span>
                {proposal.proposerId === playerId ? "Your proposal" : "Opponent proposed"}:
                {" "}{localDate(proposal.proposedAt)}
              </span>
              {proposal.proposerId !== playerId && (
                <div className="proposal-actions">
                  <button
                    className="approve-button"
                    onClick={() => void respond(proposal.id, "accept")}
                  >
                    Accept
                  </button>
                  <input
                    type="datetime-local"
                    aria-label="Counter-proposal time"
                    value={counterTimes[proposal.id] ?? ""}
                    onChange={(event) =>
                      setCounterTimes((previous) => ({
                        ...previous,
                        [proposal.id]: event.target.value
                      }))
                    }
                  />
                  <button
                    className="secondary-button"
                    onClick={() => void respond(proposal.id, "counter")}
                  >
                    Counter
                  </button>
                </div>
              )}
            </div>
          ))}
        </>
      )}
      {error && <p className="inline-error">{error.replaceAll("_", " ")}</p>}
    </div>
  );
}

interface PlayerDashboardProps {
  token: string;
  tournamentId: string;
  playerId: string;
  playerName: string;
  onOpenGame: (game: RoundGame) => void;
}

export function PlayerDashboard({
  token,
  tournamentId,
  playerId,
  playerName,
  onOpenGame
}: PlayerDashboardProps) {
  const [standings, setStandings] = useState<Standing[]>([]);
  const [loadingError, setLoadingError] = useState("");
  const { rounds, error: roundsError, refreshRounds } = useRounds(tournamentId);
  const [reviewGame, setReviewGame] = useState<(RoundGame & { roundNumber: number }) | null>(null);

  async function refreshStandings() {
    try {
      const result = await request<StandingsResponse>(
        `/api/tournaments/${tournamentId}/standings`
      );
      setStandings(result.standings);
      setLoadingError("");
    } catch (failure) {
      setLoadingError(
        failure instanceof Error ? failure.message : "Could not load standings."
      );
    }
  }

  useEffect(() => {
    void refreshStandings();
  }, [tournamentId]);

  useEffect(() => {
    const socket = io({ path: "/socket.io", auth: { token } });
    socket.on("tournament:updated", () => {
      void refreshStandings();
      void refreshRounds();
    });
    return () => socket.disconnect();
  }, [token, tournamentId]);

  const myGames = rounds.flatMap((round) =>
    round.games
      .filter(
        (game) =>
          game.whitePlayerId === playerId || game.blackPlayerId === playerId
      )
      .map((game) => ({ ...game, roundNumber: round.roundNumber }))
  );

  if (reviewGame) {
    return (
      <GameReview
        gameId={reviewGame.id}
        token={token}
        roundNumber={reviewGame.roundNumber}
        whiteName={reviewGame.whiteName}
        blackName={reviewGame.blackName ?? "Bye"}
        result={reviewGame.result}
        resultReason={reviewGame.resultReason}
        onClose={() => setReviewGame(null)}
      />
    );
  }

  return (
    <div className="tournament-view">
      <div className="section-heading">
        <div>
          <p className="eyebrow">PLAYER DASHBOARD</p>
          <h2>Welcome, {playerName}</h2>
        </div>
        <button
          className="secondary-button"
          onClick={() => {
            void refreshStandings();
            void refreshRounds();
          }}
        >
          Refresh
        </button>
      </div>
      {(loadingError || roundsError) && (
        <p className="inline-error">{loadingError || roundsError}</p>
      )}

      <section className="dashboard-section">
        <h3>Your matches</h3>
        {myGames.length === 0 ? (
          <p className="empty-state">No rounds have been published yet.</p>
        ) : myGames.map((game) => (
          <article className="dashboard-game" key={game.id}>
            <div className="dashboard-game-heading">
              <div>
                <strong>Round {game.roundNumber}</strong>
                <span>
                  {game.whiteName} vs {game.blackName ?? "Bye"}
                </span>
              </div>
              {game.blackPlayerId && game.status !== "complete" && (
                <button className="primary-button" onClick={() => onOpenGame(game)}>
                  Open match
                </button>
              )}
              {game.blackPlayerId && game.status === "complete" && (
                <button className="secondary-button" onClick={() => setReviewGame(game)}>
                  View game
                </button>
              )}
              {game.result && <span className="status">{game.result.replaceAll("_", " ")}</span>}
            </div>
            {game.blackPlayerId && game.status !== "complete" && (
              <SchedulePanel game={game} token={token} playerId={playerId} />
            )}
          </article>
        ))}
      </section>

      <section className="dashboard-section">
        <h3>Leaderboard</h3>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>#</th><th>Player</th><th>Points</th><th>Buchholz</th>
                <th>Sonneborn–Berger</th><th>Wins</th>
              </tr>
            </thead>
            <tbody>
              {standings.map((standing) => (
                <tr key={standing.playerId}>
                  <td>{standing.rank}</td>
                  <td>{standing.displayName}{standing.status === "withdrawn" ? " (withdrawn)" : ""}</td>
                  <td>{standing.points.toFixed(1)}</td>
                  <td>{standing.buchholz.toFixed(1)}</td>
                  <td>{standing.sonnebornBerger.toFixed(2)}</td>
                  <td>{standing.wins}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="dashboard-section">
        <h3>Round history</h3>
        {rounds.length === 0 ? (
          <p className="empty-state">Round pairings will appear here.</p>
        ) : rounds.map((round) => (
          <div className="round-card" key={round.roundNumber}>
            <h4>Round {round.roundNumber} · {round.status}</h4>
            {round.games.map((game) => (
              <p key={game.id}>
                {game.whiteName} vs {game.blackName ?? "Bye"}
                {" · "}{game.result?.replaceAll("_", " ") ?? game.status}
                {game.scheduledAt ? ` · ${localDate(game.scheduledAt)}` : ""}
                {game.blackPlayerId && game.status === "complete" && (
                  <button
                    className="text-button"
                    onClick={() => setReviewGame({ ...game, roundNumber: round.roundNumber })}
                  >
                    View game
                  </button>
                )}
              </p>
            ))}
          </div>
        ))}
      </section>
    </div>
  );
}

interface AdminDashboardProps {
  token: string;
  players: Player[];
  tournaments: Tournament[];
  selectedTournamentId: string;
  onSelectTournament: (tournamentId: string) => void;
  onTournamentCreated: (tournament: Tournament) => Promise<void>;
  onRefreshTournaments: () => Promise<void>;
  onRefreshPlayers: () => Promise<void>;
}

export function AdminDashboard({
  token,
  players,
  tournaments,
  selectedTournamentId,
  onSelectTournament,
  onTournamentCreated,
  onRefreshTournaments,
  onRefreshPlayers
}: AdminDashboardProps) {
  const { rounds, error, refreshRounds, setError } =
    useRounds(selectedTournamentId);
  const [working, setWorking] = useState(false);
  const [newTournamentName, setNewTournamentName] = useState("");
  const tournament = tournaments.find(
    (item) => item.id === selectedTournamentId
  );
  const approvedCount = players.filter(
    (player) => player.status === "approved"
  ).length;
  const hasPublishedRounds = rounds.length > 0;
  const allResultsRecorded = rounds.every((round) =>
    round.games.every((game) => game.status === "complete" && game.result !== null)
  );

  async function refreshAll() {
    await Promise.all([
      onRefreshTournaments(),
      selectedTournamentId ? onRefreshPlayers() : Promise.resolve(),
      refreshRounds()
    ]);
  }

  useEffect(() => {
    const socket = io({ path: "/socket.io", auth: { token } });
    socket.on("tournament:updated", () => {
      void onRefreshTournaments();
      void onRefreshPlayers();
      void refreshRounds();
    });
    return () => socket.disconnect();
  }, [token, selectedTournamentId]);

  async function action<T>(
    url: string,
    body: unknown,
    success: string,
    method: "POST" = "POST"
  ): Promise<T | null> {
    setWorking(true);
    try {
      const result = await request<T>(url, { token, method, body });
      setError(success);
      await refreshAll();
      return result;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message.replaceAll("_", " ") : "Request failed.");
      return null;
    } finally {
      setWorking(false);
    }
  }

  async function setSchedule(game: RoundGame, localTime: string) {
    const proposedAt = toUtc(localTime);
    if (!proposedAt) {
      setError("Choose a valid future date and time.");
      return;
    }
    await action(
      `/api/admin/games/${game.id}/schedule`,
      { proposedAt },
      "Match time set."
    );
  }

  async function createTournament(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setWorking(true);
    try {
      const result = await request<{ tournament: Tournament }>(
        "/api/admin/tournaments",
        { token, method: "POST", body: { name: newTournamentName } }
      );
      setNewTournamentName("");
      await onTournamentCreated(result.tournament);
      setError("Tournament created and registration opened.");
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message.replaceAll("_", " ")
          : "Could not create tournament."
      );
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="tournament-view">
      <div className="section-heading">
        <div>
          <p className="eyebrow">ADMINISTRATION</p>
          <h2>Tournaments</h2>
        </div>
        <button className="secondary-button" onClick={() => void refreshAll()}>Refresh</button>
      </div>
      <form className="schedule-form" onSubmit={(event) => void createTournament(event)}>
        <label>
          New tournament name
          <input
            maxLength={64}
            value={newTournamentName}
            onChange={(event) => setNewTournamentName(event.target.value)}
            required
          />
        </label>
        <button className="primary-button" disabled={working} type="submit">
          Create tournament
        </button>
      </form>
      <label>
        Manage tournament
        <select
          value={selectedTournamentId}
          onChange={(event) => onSelectTournament(event.target.value)}
        >
          <option value="">Select a tournament</option>
          {tournaments.map((item) => (
            <option value={item.id} key={item.id}>
              {item.name} · {item.status}
            </option>
          ))}
        </select>
      </label>
      {(error) && <p className="notice" role="status">{error.replaceAll("_", " ")}</p>}

      {!tournament ? (
        <p className="empty-state">Create or select a tournament to manage it.</p>
      ) : (
        <>
      <section className="dashboard-section">
        <h3>{tournament.name}</h3>
        <p className="count">
          Status: {tournament.status} · {approvedCount} of 15 approved
        </p>
      </section>
      <section className="dashboard-section">
        <h3>Player approvals</h3>
      <div className="player-list">
        {players.length === 0 ? (
          <p className="empty-state">No players have registered yet.</p>
        ) : players.map((player) => (
          <div className="player-row" key={player.id}>
            <div>
              <strong>{player.displayName}</strong>
              <span className={`status status-${player.status}`}>
                {player.accountDeleted ? "account deleted" : player.status}
              </span>
            </div>
            {!player.accountDeleted &&
              player.status === "pending" &&
              approvedCount < 15 && (
              <button
                className="approve-button"
                disabled={working}
                onClick={() =>
                  void action(
                    `/api/admin/tournaments/${tournament.id}/players/${player.id}/approve`,
                    {},
                    "Player approved."
                  )
                }
              >
                Approve
              </button>
            )}
            {!player.accountDeleted && player.status === "approved" && (
              <button
                className="secondary-button"
                disabled={working}
                onClick={() => {
                  if (window.confirm(`Withdraw ${player.displayName} from future rounds?`)) {
                    void action(
                      `/api/admin/tournaments/${tournament.id}/players/${player.id}/withdraw`,
                      {},
                      "Player withdrawn."
                    );
                  }
                }}
              >
                Withdraw
              </button>
            )}
            {!player.accountDeleted && player.status === "withdrawn" &&
              tournament.status !== "complete" && (
              <button
                className="secondary-button"
                disabled={working}
                onClick={() =>
                  void action(
                    `/api/admin/tournaments/${tournament.id}/players/${player.id}/reenroll`,
                    {},
                    "Player re-enrolled for future rounds."
                  )
                }
              >
                Re-enroll
              </button>
            )}
            {!player.accountDeleted && (
              <button
                className="text-button"
                disabled={working}
                onClick={() => {
                  if (
                    window.confirm(
                      `Disable ${player.displayName}'s account in every tournament? Their history will be kept.`
                    )
                  ) {
                    void action(
                      `/api/admin/players/${player.id}/delete`,
                      {},
                      "Account disabled everywhere; history preserved."
                    );
                  }
                }}
              >
                Delete account
              </button>
            )}
          </div>
        ))}
      </div>
      </section>

      <div className="round-admin-actions">
        <button
          className="primary-button"
          disabled={
            working ||
            tournament.status !== "running" ||
            approvedCount < 7 ||
            !allResultsRecorded
          }
          onClick={() =>
            void action(
              `/api/admin/tournaments/${tournament.id}/rounds/publish`,
              {},
              "Next round published."
            )
          }
        >
          Publish next round
        </button>
        {tournament.status === "registration" && !hasPublishedRounds && (
          <button
            className="secondary-button"
            disabled={working || approvedCount < 9 || approvedCount > 15}
            onClick={() =>
              void action(
                `/api/admin/tournaments/${tournament.id}/start`,
                {},
                "Tournament started."
              )
            }
          >
            Start tournament
          </button>
        )}
        {tournament.status !== "complete" && (
          <button
            className="secondary-button"
            disabled={working || !allResultsRecorded}
            onClick={() => {
              if (
                window.confirm(
                  "End this tournament? It cannot accept more players or rounds."
                )
              ) {
                void action(
                  `/api/admin/tournaments/${tournament.id}/end`,
                  {},
                  "Tournament ended."
                );
              }
            }}
          >
            End tournament
          </button>
        )}
      </div>
      {tournament.status === "registration" && approvedCount < 9 && (
        <p className="hint">
          Approve {9 - approvedCount} more player(s) to start (9 to 15 allowed).
          Publish next round unlocks after the tournament starts.
        </p>
      )}
      {tournament.status === "running" && approvedCount < 7 && (
        <p className="hint">At least 7 approved players are needed to publish a round.</p>
      )}
      {hasPublishedRounds && !allResultsRecorded && (
        <p className="hint">
          Round {rounds[rounds.length - 1].roundNumber} is published. Matches
          start when both players are Ready; set times to coordinate play and
          handle no-shows. Publish the next round after every result is recorded.
        </p>
      )}

      <section className="dashboard-section">
        <h3>Rounds and game administration</h3>
        {rounds.map((round) => (
          <div className="round-card" key={round.roundNumber}>
            <h4>Round {round.roundNumber} · {round.status}</h4>
            {round.games.map((game) => (
              <AdminGameRow
                key={game.id}
                game={game}
                token={token}
                working={working}
                onSetSchedule={setSchedule}
                onAction={action}
              />
            ))}
          </div>
        ))}
      </section>
        </>
      )}
    </div>
  );
}

interface AdminGameRowProps {
  game: RoundGame;
  token: string;
  working: boolean;
  onSetSchedule: (game: RoundGame, localTime: string) => Promise<void>;
  onAction: <T>(
    url: string,
    body: unknown,
    success: string,
    method?: "POST"
  ) => Promise<T | null>;
}

function AdminGameRow({
  game,
  working,
  onSetSchedule,
  onAction
}: AdminGameRowProps) {
  const [localTime, setLocalTime] = useState("");
  const [result, setResult] = useState("draw");
  const forfeitAllowed =
    game.scheduledAt !== null &&
    Date.now() >= Date.parse(game.scheduledAt) + 10 * 60 * 1000 &&
    (game.status === "scheduled" || game.status === "ready");

  return (
    <article className="admin-game">
      <div className="dashboard-game-heading">
        <div>
          <strong>{game.whiteName} vs {game.blackName ?? "Bye"}</strong>
          <span>{game.status}{game.result ? ` · ${game.result.replaceAll("_", " ")}` : ""}</span>
        </div>
        {game.scheduledAt && <span>{localDate(game.scheduledAt)}</span>}
      </div>
      {game.blackPlayerId && game.status !== "complete" && !game.scheduledAt && (
        <div className="schedule-form">
          <label>
            Set match time
            <input
              type="datetime-local"
              value={localTime}
              onChange={(event) => setLocalTime(event.target.value)}
            />
          </label>
          <button
            className="secondary-button"
            disabled={working}
            onClick={() => void onSetSchedule(game, localTime)}
          >
            Set time
          </button>
        </div>
      )}
      {forfeitAllowed && (
        <div className="game-admin-actions">
          <button
            className="secondary-button"
            disabled={working}
            onClick={() =>
              void onAction(
                `/api/admin/games/${game.id}/forfeit`,
                { whiteAbsent: true, blackAbsent: false },
                "Forfeit recorded."
              )
            }
          >
            White absent
          </button>
          <button
            className="secondary-button"
            disabled={working}
            onClick={() =>
              void onAction(
                `/api/admin/games/${game.id}/forfeit`,
                { whiteAbsent: false, blackAbsent: true },
                "Forfeit recorded."
              )
            }
          >
            Black absent
          </button>
          <button
            className="secondary-button"
            disabled={working}
            onClick={() =>
              void onAction(
                `/api/admin/games/${game.id}/forfeit`,
                { whiteAbsent: true, blackAbsent: true },
                "Double forfeit recorded."
              )
            }
          >
            Both absent
          </button>
        </div>
      )}
      {game.blackPlayerId && (
        <div className="game-admin-actions">
          <select value={result} onChange={(event) => setResult(event.target.value)}>
            <option value="white_win">White wins</option>
            <option value="draw">Draw</option>
            <option value="black_win">Black wins</option>
            <option value="double_forfeit">Both get 0</option>
          </select>
          <button
            className="secondary-button"
            disabled={working}
            onClick={() => {
              if (window.confirm("Override this game's result?")) {
                void onAction(
                  `/api/admin/games/${game.id}/result`,
                  { result },
                  "Result overridden."
                );
              }
            }}
          >
            Override result
          </button>
        </div>
      )}
    </article>
  );
}

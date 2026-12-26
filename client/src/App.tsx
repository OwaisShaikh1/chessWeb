import { useEffect, useState, type FormEvent } from "react";
import { request } from "./api";
import { GameRoom } from "./GameRoom";
import {
  AdminDashboard,
  PlayerDashboard,
  type Player,
  type RoundGame
} from "./TournamentViews";

interface PlayerListResponse {
  players: Player[];
}

type Mode = "join" | "player" | "admin";

function readableError(error: unknown): string {
  const code = error instanceof Error ? error.message : "request_failed";
  const messages: Record<string, string> = {
    invalid_player_password: "The shared player password is incorrect.",
    server_unavailable:
      "The server is not reachable. Start npm run dev and check the server terminal.",
    invalid_server_response:
      "The server returned an invalid response. Check the server terminal.",
    empty_server_response:
      "The server returned an empty response. Check the server terminal.",
    name_taken_or_registration_closed:
      "That name is already registered, or registration has closed.",
    invalid_registration: "Use a name up to 32 characters and a password of 8–72 bytes.",
    invalid_credentials: "The name or password is incorrect.",
    server_error_500:
      "The server failed while handling the request. Check the server terminal.",
    player_not_approved: "Your account is waiting for admin approval.",
    at_least_7_approved_players_required:
      "At least 7 players must be approved to play 7 rounds without repeat opponents or a second bye.",
    maximum_15_approved_players:
      "The tournament can have no more than 15 approved players.",
    tournament_already_started: "The tournament has already started.",
    player_not_pending_or_registration_closed:
      "This player is no longer awaiting approval or registration has closed."
  };
  return messages[code] ?? code.replaceAll("_", " ");
}

export function App() {
  const [mode, setMode] = useState<Mode>("join");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [token, setToken] = useState(
    () => sessionStorage.getItem("chessToken") ?? ""
  );
  const [playerId, setPlayerId] = useState(
    () => sessionStorage.getItem("chessPlayerId") ?? ""
  );
  const [playerName, setPlayerName] = useState(
    () => sessionStorage.getItem("chessPlayerName") ?? ""
  );
  const [role, setRole] = useState(
    () => sessionStorage.getItem("chessRole") ?? ""
  );
  const [players, setPlayers] = useState<Player[]>([]);
  const [openGame, setOpenGame] = useState<RoundGame | null>(null);

  useEffect(() => {
    if (role === "admin" && token) {
      void loadPlayers(token);
    }
  }, [role, token]);

  async function loadPlayers(adminToken: string) {
    try {
      const result = await request<PlayerListResponse>("/api/admin/players", {
        token: adminToken
      });
      setPlayers(result.players);
      setMessage("");
    } catch (error) {
      setMessage(readableError(error));
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    try {
      if (mode === "join") {
        const result = await request<{ message: string }>("/api/auth/register", {
          method: "POST",
          body: { name, password }
        });
        setMessage(result.message);
      } else if (mode === "player") {
        const result = await request<{ token: string; player: Player }>(
          "/api/auth/login",
          { method: "POST", body: { name, password } }
        );
        storeSession(result.token, "player", result.player);
        setMessage(`Welcome, ${result.player.displayName}.`);
      } else {
        const result = await request<{ token: string }>("/api/admin/login", {
          method: "POST",
          body: { password }
        });
        storeSession(result.token, "admin");
        setMessage("Admin signed in.");
      }
    } catch (error) {
      setMessage(readableError(error));
    }
  }

  function storeSession(value: string, newRole: string, player?: Player) {
    sessionStorage.setItem("chessToken", value);
    sessionStorage.setItem("chessRole", newRole);
    if (player) {
      sessionStorage.setItem("chessPlayerId", player.id);
      sessionStorage.setItem("chessPlayerName", player.displayName);
      setPlayerId(player.id);
      setPlayerName(player.displayName);
    }
    setToken(value);
    setRole(newRole);
  }

  function signOut() {
    sessionStorage.removeItem("chessToken");
    sessionStorage.removeItem("chessRole");
    sessionStorage.removeItem("chessPlayerId");
    sessionStorage.removeItem("chessPlayerName");
    setToken("");
    setRole("");
    setPlayerId("");
    setPlayerName("");
    setPlayers([]);
    setOpenGame(null);
    setMessage("Signed out.");
  }

  return (
    <main className="page">
      <header className="topbar">
        <a className="brand" href="/">
          <span className="brand-mark" aria-hidden="true">♞</span>
          <span>Friends Chess<br />Championship</span>
        </a>
        <span className="season">7 rounds · 10 + 0</span>
      </header>

      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">THE BOARD IS YOURS</p>
          <h1>Good games.<br /><span>Great friends.</span></h1>
          <p className="intro">
            A private Swiss chess championship for our crew. Get approved,
            find your next opponent, and play.
          </p>
        </div>
        <div className="board-art" aria-hidden="true">
          <span>♜</span><span>♞</span><span>♝</span><span>♛</span>
          <span>♚</span><span>♝</span><span>♞</span><span>♜</span>
          <span>♟</span><span>♟</span><span>♟</span><span>♟</span>
          <span>♟</span><span>♟</span><span>♟</span><span>♟</span>
        </div>
      </section>

      <section className={`panel ${role ? "panel-wide" : ""}`}>
        {role ? (
          <div className="session-bar">
            <span>{role === "admin" ? "Administrator" : "Player"} session active</span>
            <button className="text-button" onClick={signOut}>Sign out</button>
          </div>
        ) : (
          <div className="tabs" role="tablist" aria-label="Account options">
            <button className={mode === "join" ? "active" : ""} onClick={() => { setMode("join"); setMessage(""); }}>Join</button>
            <button className={mode === "player" ? "active" : ""} onClick={() => { setMode("player"); setMessage(""); }}>Player sign in</button>
            <button className={mode === "admin" ? "active" : ""} onClick={() => { setMode("admin"); setMessage(""); }}>Admin</button>
          </div>
        )}

        {role === "admin" ? (
          <AdminDashboard
            token={token}
            players={players}
            onRefreshPlayers={() => loadPlayers(token)}
          />
        ) : role === "player" && playerId ? (
          openGame ? (
            <GameRoom
              gameId={openGame.id}
              token={token}
              playerId={playerId}
              whiteName={openGame.whiteName}
              blackName={openGame.blackName ?? "Bye"}
              onClose={() => setOpenGame(null)}
            />
          ) : (
            <PlayerDashboard
              token={token}
              playerId={playerId}
              playerName={playerName}
              onOpenGame={setOpenGame}
            />
          )
        ) : (
          <form onSubmit={(event) => void submit(event)} className="account-form">
            <p className="eyebrow">
              {mode === "join" ? "SAVE YOUR SEAT" : mode === "admin" ? "TOURNAMENT CONTROL" : "WELCOME BACK"}
            </p>
            <h2>
              {mode === "join" ? "Join the championship" : mode === "admin" ? "Admin sign in" : "Player sign in"}
            </h2>
            {mode !== "admin" && (
              <label>
                Player name
                <input
                  autoComplete="username"
                  maxLength={32}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="How friends know you"
                  required
                />
              </label>
            )}
            <label>
              Password
              <input
                autoComplete="current-password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </label>
            <button className="primary-button full-width" type="submit">
              {mode === "join" ? "Request to join" : "Sign in"}
            </button>
            {mode === "join" && (
              <p className="hint">
                Use the shared player password. New accounts need admin approval.
              </p>
            )}
          </form>
        )}
        {message && <p className="notice" role="status">{message}</p>}
      </section>
      <footer>Play fair. Have fun. ♟</footer>
    </main>
  );
}

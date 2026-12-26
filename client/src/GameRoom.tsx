import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Chessboard } from "react-chessboard";
import { io, type Socket } from "socket.io-client";
import { Chess } from "chess.js";
import { request } from "./api";
import { getGameOutcome } from "./gameOutcome";

interface GameState {
  gameId: string;
  roundNumber: number;
  whitePlayerId: string;
  blackPlayerId: string | null;
  status: "scheduled" | "ready" | "active" | "complete";
  result: string | null;
  resultReason: string | null;
  fen: string;
  turn: "w" | "b";
  whiteTimeMs: number;
  blackTimeMs: number;
  whiteReady: boolean;
  blackReady: boolean;
  scheduledAt: string | null;
  drawOfferBy: string | null;
  ply: number;
}

interface GameMove {
  ply: number;
  san: string;
  from: string;
  to: string;
  promotion: string | null;
}

interface GameMoveResponse {
  moves: GameMove[];
}

interface GameRoomProps {
  gameId: string;
  token: string;
  playerId: string;
  whiteName: string;
  blackName: string;
  onClose: () => void;
}

function formatClock(milliseconds: number): string {
  const seconds = Math.ceil(Math.max(0, milliseconds) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function localDate(value: string | null): string {
  return value ? new Date(value).toLocaleString() : "Not scheduled";
}

function errorText(code: string): string {
  const messages: Record<string, string> = {
    not_your_turn: "It isn’t your turn.",
    illegal_move: "That move is not legal.",
    not_a_game_participant: "Only the two players can enter this match.",
    ready_change_unavailable: "You can change your Ready status only before the match starts.",
    game_not_active: "This match has not started or has already ended.",
    draw_offer_unavailable: "A draw offer is already pending.",
    draw_response_unavailable: "There is no draw offer for you to answer.",
    time_expired: "Your clock has run out.",
    stale_game_state: "The board changed. Reconnecting to the current position."
  };
  return messages[code] ?? code.replaceAll("_", " ");
}

export function GameRoom({
  gameId,
  token,
  playerId,
  whiteName,
  blackName,
  onClose
}: GameRoomProps) {
  const socketRef = useRef<Socket | null>(null);
  const [state, setState] = useState<GameState | null>(null);
  const [moves, setMoves] = useState<GameMove[]>([]);
  const [updatedAt, setUpdatedAt] = useState(Date.now());
  const [now, setNow] = useState(Date.now());
  const [connected, setConnected] = useState(false);
  const [message, setMessage] = useState("");
  const [selectedSquare, setSelectedSquare] = useState<string | null>(null);
  const [promotionMove, setPromotionMove] = useState<{
    from: string;
    to: string;
  } | null>(null);

  useEffect(() => {
    const socket = io({
      path: "/socket.io",
      auth: { token },
      reconnection: true
    });
    socketRef.current = socket;

    function updateState(next: GameState) {
      setState(next);
      setUpdatedAt(Date.now());
    }

    socket.on("connect", () => {
      setConnected(true);
      setMessage("");
      socket.emit("game:join", { gameId });
      void request<GameMoveResponse>(`/api/games/${gameId}/moves`, { token })
        .then((response) => setMoves(response.moves))
        .catch((error: unknown) => {
          setMessage(error instanceof Error ? error.message : "Could not load moves.");
        });
    });
    socket.on("disconnect", () => setConnected(false));
    socket.on("connect_error", () => {
      setConnected(false);
      setMessage("Connection lost. Reconnecting…");
    });
    socket.on("game:state", (next: GameState) => updateState(next));
    socket.on("game:ready:changed", (next: GameState) => updateState(next));
    socket.on("game:started", (next: GameState) => updateState(next));
    socket.on(
      "game:move:accepted",
      (payload: { move: GameMove; state: GameState }) => {
        updateState(payload.state);
        setMoves((previous) =>
          previous.some((move) => move.ply === payload.move.ply)
            ? previous
            : [...previous, payload.move].sort((a, b) => a.ply - b.ply)
        );
      }
    );
    socket.on("game:clock", (next: GameState) => updateState(next));
    socket.on("game:draw:offered", (next: GameState) => {
      updateState(next);
      setMessage("Your opponent offered a draw.");
    });
    socket.on("game:draw:declined", (next: GameState) => updateState(next));
    socket.on("game:result", (next: GameState) => {
      updateState(next);
      setMessage(`Game finished: ${next.resultReason ?? next.result ?? "result recorded"}.`);
    });
    socket.on("game:error", (error: { code: string }) => {
      setMessage(errorText(error.code));
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [gameId, token]);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    setSelectedSquare(null);
  }, [state?.ply, state?.status, state?.turn]);

  function displayClock(color: "w" | "b"): string {
    if (!state) return "10:00";
    const base = color === "w" ? state.whiteTimeMs : state.blackTimeMs;
    const isRunning = state.status === "active" && state.turn === color;
    return formatClock(base - (isRunning ? now - updatedAt : 0));
  }

  function sendMove(from: string, to: string, promotion: string | null) {
    socketRef.current?.emit("game:move", { gameId, from, to, promotion });
    setSelectedSquare(null);
    setPromotionMove(null);
    setMessage("");
  }

  const ownColor = state?.whitePlayerId === playerId ? "w" : "b";
  const canMove = Boolean(
    state?.status === "active" && state.turn === ownColor && connected
  );
  const selectedMoves = useMemo(() => {
    if (!canMove || !state || !selectedSquare) return [];
    return new Chess(state.fen)
      .moves({ verbose: true })
      .filter((move) => move.from === selectedSquare);
  }, [canMove, selectedSquare, state]);
  const squareStyles: Record<string, CSSProperties> = {};
  if (selectedSquare && canMove) {
    squareStyles[selectedSquare] = {
      boxShadow: "inset 0 0 0 4px rgba(255, 193, 7, 0.9)"
    };
    for (const move of selectedMoves) {
      squareStyles[move.to] = {
        ...squareStyles[move.to],
        background:
          "radial-gradient(circle, rgba(15, 23, 42, 0.28) 20%, transparent 22%)"
      };
    }
  }

  function onPieceDrop({
    sourceSquare,
    targetSquare,
    piece
  }: {
    sourceSquare: string;
    targetSquare: string | null;
    piece: { pieceType: string };
  }): boolean {
    if (!canMove || !targetSquare) return false;

    const reachesPromotionRank =
      piece.pieceType.endsWith("P") &&
      ((ownColor === "w" && targetSquare.endsWith("8")) ||
        (ownColor === "b" && targetSquare.endsWith("1")));
    if (reachesPromotionRank) {
      setPromotionMove({ from: sourceSquare, to: targetSquare });
    } else {
      sendMove(sourceSquare, targetSquare, null);
    }
    return false;
  }

  function onSquareClick(piece: { pieceType: string } | null, square: string) {
    if (!canMove || !state) return;

    const selectedMove = selectedMoves.find((move) => move.to === square);
    if (selectedMove) {
      if (selectedMove.promotion) {
        setPromotionMove({ from: selectedMove.from, to: selectedMove.to });
      } else {
        sendMove(selectedMove.from, selectedMove.to, null);
      }
      return;
    }

    if (piece?.pieceType.startsWith(ownColor)) {
      setSelectedSquare(square);
    } else {
      setSelectedSquare(null);
    }
  }

  const ownReady = ownColor === "w" ? state?.whiteReady : state?.blackReady;
  const opponentOffer =
    state?.drawOfferBy !== null && state?.drawOfferBy !== playerId;
  const outcome =
    state?.status === "complete"
      ? getGameOutcome(state.result, ownColor)
      : null;

  return (
    <section className="game-room">
      <div className="game-room-header">
        <button className="secondary-button" onClick={onClose}>← Back</button>
        <div>
          <p className="eyebrow">ROUND {state?.roundNumber ?? "—"}</p>
          <h2>Match room</h2>
        </div>
        <span className={`connection ${connected ? "online" : ""}`}>
          {connected ? "Connected" : "Reconnecting"}
        </span>
      </div>

      <div className="game-layout">
        <div className="board-column">
          <div className={`clock ${state?.turn === "b" && state.status === "active" ? "clock-active" : ""}`}>
            <span>♚ {blackName}</span><strong>{displayClock("b")}</strong>
          </div>
          <div className="board-wrap">
            <Chessboard
              options={{
                position: state?.fen,
                boardOrientation: ownColor === "w" ? "white" : "black",
                allowDragging: canMove,
                canDragPiece: ({ piece }) =>
                  piece.pieceType.startsWith(ownColor),
                squareStyles,
                onSquareClick: ({ piece, square }) => onSquareClick(piece, square),
                onPieceDrop
              }}
            />
            {outcome && (
              <div className="game-result-backdrop">
                <div
                  className="game-result-dialog"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="game-result-title"
                >
                  <p className="eyebrow">GAME OVER</p>
                  <h2
                    id="game-result-title"
                    className={`game-result-${outcome.tone}`}
                  >
                    {outcome.label}
                  </h2>
                  <p>
                    {state?.resultReason?.replaceAll("_", " ") ??
                      "The game has ended."}
                  </p>
                  <button
                    className="primary-button full-width"
                    onClick={onClose}
                  >
                    Back to matches
                  </button>
                </div>
              </div>
            )}
          </div>
          <div className={`clock ${state?.turn === "w" && state.status === "active" ? "clock-active" : ""}`}>
            <span>♔ {whiteName}</span><strong>{displayClock("w")}</strong>
          </div>
        </div>

        <aside className="game-side-panel">
          <div className="schedule-summary">
            <span>Agreed match time</span>
            <strong>{localDate(state?.scheduledAt ?? null)}</strong>
          </div>
          {state?.status === "scheduled" || state?.status === "ready" ? (
            <>
              <p className="hint">
                Ready: {state.whiteReady ? "White" : "—"} ·{" "}
                {state.blackReady ? "Black" : "—"}. The match starts as soon as
                both players are Ready; you can change your status while waiting.
              </p>
              <button
                className="primary-button full-width"
                disabled={!connected}
                onClick={() =>
                  socketRef.current?.emit(
                    ownReady ? "game:not-ready" : "game:ready",
                    { gameId }
                  )
                }
              >
                {ownReady ? "I’m not ready" : "I’m Ready"}
              </button>
            </>
          ) : null}

          {state?.status === "active" ? (
            <div className="game-actions">
              <p className="hint">
                {canMove
                  ? "Tap a piece and a highlighted square, or drag a piece to move."
                  : connected
                    ? "Waiting for your opponent’s move."
                    : "Reconnecting to the match…"}
              </p>
              {opponentOffer ? (
                <>
                  <button
                    className="primary-button full-width"
                    onClick={() =>
                      socketRef.current?.emit("game:draw:respond", {
                        gameId,
                        accept: true
                      })
                    }
                  >
                    Accept draw
                  </button>
                  <button
                    className="secondary-button full-width"
                    onClick={() =>
                      socketRef.current?.emit("game:draw:respond", {
                        gameId,
                        accept: false
                      })
                    }
                  >
                    Decline draw
                  </button>
                </>
              ) : (
                <button
                  className="secondary-button full-width"
                  disabled={Boolean(state.drawOfferBy)}
                  onClick={() =>
                    socketRef.current?.emit("game:draw:offer", { gameId })
                  }
                >
                  {state.drawOfferBy ? "Draw offered" : "Offer draw"}
                </button>
              )}
              <button
                className="resign-button full-width"
                onClick={() => {
                  if (window.confirm("Resign this game?")) {
                    socketRef.current?.emit("game:resign", { gameId });
                  }
                }}
              >
                Resign
              </button>
            </div>
          ) : null}

          {state?.status === "complete" && (
            <div className="result-card">
              <span>Result</span>
              <strong>{state.result?.replaceAll("_", " ")}</strong>
              <small>{state.resultReason?.replaceAll("_", " ")}</small>
            </div>
          )}

          <div className="move-list">
            <h3>Moves</h3>
            {moves.length === 0 ? (
              <p className="empty-state">Moves appear here as they are played.</p>
            ) : (
              <ol>
                {moves.map((move, index) => (
                  <li key={move.ply}>
                    <span>{Math.ceil((index + 1) / 2)}.</span>
                    <span>{move.san}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </aside>
      </div>

      {message && <p className="notice" role="status">{message}</p>}
      {promotionMove && (
        <div className="promotion-backdrop">
          <div className="promotion-dialog" role="dialog" aria-modal="true" aria-label="Choose promotion piece">
            <h3>Promote pawn</h3>
            <div>
              {(["q", "r", "b", "n"] as const).map((piece) => (
                <button key={piece} onClick={() => sendMove(promotionMove.from, promotionMove.to, piece)}>
                  {piece.toUpperCase()}
                </button>
              ))}
            </div>
            <button className="text-button" onClick={() => setPromotionMove(null)}>Cancel</button>
          </div>
        </div>
      )}
    </section>
  );
}

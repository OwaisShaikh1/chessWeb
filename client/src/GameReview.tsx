import { useEffect, useMemo, useState } from "react";
import { Chessboard } from "react-chessboard";
import { Chess } from "chess.js";
import { request } from "./api";
import { buildGame, type ReviewMove } from "./pgn";

interface GameReviewProps {
  gameId: string;
  token: string;
  roundNumber: number;
  whiteName: string;
  blackName: string;
  result: string | null;
  resultReason: string | null;
  onClose: () => void;
}

export function GameReview(props: GameReviewProps) {
  const { gameId, token, roundNumber, whiteName, blackName, result, resultReason, onClose } = props;
  const [moves, setMoves] = useState<ReviewMove[] | null>(null);
  const [ply, setPly] = useState(0);
  const [message, setMessage] = useState("");

  useEffect(() => {
    void request<{ moves: ReviewMove[] }>(`/api/games/${gameId}/moves`, { token })
      .then((response) => {
        setMoves(response.moves);
        setPly(response.moves.length);
      })
      .catch((error: unknown) => {
        setMessage(error instanceof Error ? error.message : "Could not load the game.");
      });
  }, [gameId, token]);

  const game = useMemo(
    () => buildGame(moves ?? [], { roundNumber, whiteName, blackName, result, resultReason }),
    [moves, roundNumber, whiteName, blackName, result, resultReason]
  );
  const position = ply === 0 ? new Chess().fen() : game.history[ply - 1]?.after;
  const total = game.history.length;

  function download() {
    const url = URL.createObjectURL(new Blob([game.pgn], { type: "application/x-chess-pgn" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `round-${roundNumber}-${whiteName}-vs-${blackName}.pgn`.replace(/[^\w.-]+/g, "_");
    link.click();
    URL.revokeObjectURL(url);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(game.pgn);
      setMessage("PGN copied.");
    } catch {
      setMessage("Could not copy. Use Download instead.");
    }
  }

  return (
    <section className="game-room">
      <div className="game-room-header">
        <button className="secondary-button" onClick={onClose}>← Back</button>
        <div>
          <p className="eyebrow">ROUND {roundNumber}</p>
          <h2>{whiteName} vs {blackName}</h2>
        </div>
      </div>

      <div className="game-layout">
        <div className="board-column">
          <div className="board-wrap">
            <Chessboard options={{ position, allowDragging: false }} />
          </div>
          <div className="review-controls">
            <button className="secondary-button" disabled={ply === 0} onClick={() => setPly(0)}>Start</button>
            <button className="secondary-button" disabled={ply === 0} onClick={() => setPly(ply - 1)}>Previous</button>
            <button className="secondary-button" disabled={ply >= total} onClick={() => setPly(ply + 1)}>Next</button>
            <button className="secondary-button" disabled={ply >= total} onClick={() => setPly(total)}>End</button>
          </div>
        </div>

        <aside className="game-side-panel">
          <div className="result-card">
            <span>Result</span>
            <strong>{result?.replaceAll("_", " ")}</strong>
            <small>{resultReason?.replaceAll("_", " ")}</small>
          </div>
          <div className="move-list">
            <h3>Moves</h3>
            {moves && total === 0 ? (
              <p className="empty-state">No moves were played.</p>
            ) : (
              <ol>
                {game.history.map((move, index) => (
                  <li key={index}>
                    <span>{Math.floor(index / 2) + 1}.</span>
                    <button className="text-button" aria-current={ply === index + 1} onClick={() => setPly(index + 1)}>
                      {move.san}
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </div>
          <button className="primary-button full-width" disabled={!moves} onClick={download}>Download PGN</button>
          <button className="secondary-button full-width" disabled={!moves} onClick={() => void copy()}>Copy PGN</button>
          {message && <p className="notice" role="status">{message}</p>}
        </aside>
      </div>
    </section>
  );
}

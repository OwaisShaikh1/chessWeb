import { afterEach, describe, expect, it, vi } from "vitest";
import { startRenderKeepAlive } from "../server/src/renderKeepAlive.js";

describe("Render keep-alive", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("pings the health endpoint every two minutes until stopped", async () => {
    vi.useFakeTimers();
    const fetcher: typeof fetch = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    const stop = startRenderKeepAlive("https://chess.example");

    try {
      await vi.advanceTimersByTimeAsync(119_999);
      expect(fetcher).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledWith(
        new URL("https://chess.example/api/health"),
        { signal: expect.any(AbortSignal) }
      );

      stop();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      vi.unstubAllGlobals();
    }
  });
});

const PING_INTERVAL_MS = 2 * 60 * 1000;
const PING_TIMEOUT_MS = 10 * 1000;

export function startRenderKeepAlive(baseUrl: string): () => void {
  const healthUrl = new URL("/api/health", baseUrl);
  const timer = setInterval(() => {
    void fetch(healthUrl, { signal: AbortSignal.timeout(PING_TIMEOUT_MS) })
      .then(async (response) => {
        await response.arrayBuffer();
        if (!response.ok) {
          throw new Error(`Health ping returned HTTP ${response.status}`);
        }
      })
      .catch((error: unknown) => {
        console.error("Render keep-alive ping failed:", error);
      });
  }, PING_INTERVAL_MS);
  timer.unref();

  return () => clearInterval(timer);
}

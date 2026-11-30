type BunServerLike = { timeout(req: Request, seconds: number): void };
type SrvxRequest = Request & { runtime?: { bun?: { server?: BunServerLike } } };

/**
 * Turns off the server's idle timeout for one long-lived request (SSE).
 *
 * Timber's production build serves through Nitro's bun preset, which starts
 * `Bun.serve` with Bun's default 10s `idleTimeout` and offers no setting for
 * it. srvx exposes the Bun server on `req.runtime.bun.server`, and
 * `server.timeout(req, 0)` disables the timeout for just this request.
 *
 * Under `vite dev` `req.runtime.bun` is absent and this does nothing; Vite's
 * Node-style server has no idle timeout to disable. If a future Timber or
 * Nitro version stops exposing the server here, the stream is cut after 10s
 * of quiet and the browser's EventSource reconnects with `Last-Event-ID`, so
 * no change is lost, only the connection churns.
 */
export function keepRequestOpen(req: Request): void {
  (req as SrvxRequest).runtime?.bun?.server?.timeout(req, 0);
}

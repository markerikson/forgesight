import { getConfig } from "./ctx.ts";

const ALWAYS_ALLOWED = ["localhost", "127.0.0.1", "[::1]"];

function forbidden(reason: string): Response {
  return Response.json({ error: reason }, { status: 403 });
}

function requestHost(req: Request): string | null {
  return req.headers.get("host") ?? (URL.canParse(req.url) ? new URL(req.url).host : null);
}

function hostnameOf(host: string): string | null {
  return URL.canParse(`http://${host}`) ? new URL(`http://${host}`).hostname.toLowerCase() : null;
}

/** Rejects requests whose Host is not in `server.allowedHosts` or loopback (DNS rebinding). */
export function hostGuard(req: Request, allowedHosts: readonly string[]): Response | null {
  const host = requestHost(req);
  const name = host ? hostnameOf(host) : null;
  if (!name) return forbidden("missing or invalid Host header");
  const allowed = [...ALWAYS_ALLOWED, ...allowedHosts.map((h) => h.toLowerCase())];
  return allowed.includes(name) ? null : forbidden(`host ${name} is not allowed`);
}

/**
 * Runs the Host check; returns the rejection, or null to continue. Cross-origin writes are
 * rejected by Timber's built-in CSRF check, which runs before `proxy.ts`.
 */
export async function guard(req: Request): Promise<Response | null> {
  const { config } = await getConfig();
  return hostGuard(req, config.server.allowedHosts);
}

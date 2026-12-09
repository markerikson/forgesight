import type { RouteContext } from "@timber-js/app/server";
import { digestHandler, refreshDigestHandler } from "#src/server/handlers/digests.ts";
import { runHandler } from "#src/server/route.ts";

export async function GET(ctx: RouteContext) {
  return runHandler(ctx.req, digestHandler);
}

export async function POST(ctx: RouteContext) {
  return runHandler(ctx.req, refreshDigestHandler);
}

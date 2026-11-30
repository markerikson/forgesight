import { type RouteContext, getSegmentParams } from "@timber-js/app/server";
import { subjectHandler } from "#src/server/handlers/subject.ts";
import { runHandler } from "#src/server/route.ts";
import { subjectKeyFor } from "#src/server/subject-ref.ts";
import { SEGMENT_PATH } from "./$segment";

export async function GET(ctx: RouteContext) {
  const { owner, repo, ref } = getSegmentParams(SEGMENT_PATH);
  return runHandler(ctx.req, subjectHandler(subjectKeyFor(owner, repo, ref)));
}

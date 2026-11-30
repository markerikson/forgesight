import { type RouteContext, getSegmentParams } from "@timber-js/app/server";
import { refreshSubjectHandler } from "#src/server/handlers/subject.ts";
import { runHandler } from "#src/server/route.ts";
import { subjectKeyFor } from "#src/server/subject-ref.ts";
import { SEGMENT_PATH } from "./$segment";

export async function POST(ctx: RouteContext) {
  const { owner, repo, ref } = getSegmentParams(SEGMENT_PATH);
  return runHandler(ctx.req, refreshSubjectHandler(subjectKeyFor(owner, repo, ref)));
}

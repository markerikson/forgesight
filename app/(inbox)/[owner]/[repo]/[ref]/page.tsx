import { getSegmentParams } from "@timber-js/app/server";
import { InboxPage } from "#src/server/inbox-page.tsx";
import { subjectKeyFor } from "#src/server/subject-ref.ts";
import { SEGMENT_PATH } from "./$segment";

export default async function SubjectPage() {
  const { owner, repo, ref } = getSegmentParams(SEGMENT_PATH);
  return <InboxPage selectedKey={subjectKeyFor(owner, repo, ref)} />;
}

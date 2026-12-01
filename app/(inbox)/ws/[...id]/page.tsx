import { getSegmentParams } from "@timber-js/app/server";
import { groupKey } from "#src/core/inbox.ts";
import { InboxPage } from "#src/server/inbox-page.tsx";
import { SEGMENT_PATH } from "./$segment";

export default async function WorkstreamPage() {
  const { id } = getSegmentParams(SEGMENT_PATH);
  return <InboxPage selectedKey={groupKey(id)} />;
}

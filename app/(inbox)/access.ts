import { deny } from "@timber-js/app/server";
import { notReadyMessage } from "#src/server/shell.ts";

/** Runs on every request before the document-lifetime layout, so a 503 is decided before anything streams. */
export default async function access() {
  const message = await notReadyMessage();
  if (message !== null) deny(503, { dangerouslyPassData: { message } });
}

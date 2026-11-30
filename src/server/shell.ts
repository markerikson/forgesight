import type { InboxPayload, SubjectDetail } from "../core/index.ts";
import type { UrlState } from "../web/store/view.ts";
import { NotReadyError, getCtx } from "./ctx.ts";
import { readInbox } from "./handlers/inbox.ts";
import { type StatusPayload, readStatus } from "./handlers/status.ts";
import { readSubject } from "./handlers/subject.ts";

export type ShellData =
  | {
      ready: true;
      status: StatusPayload;
      url: UrlState;
      inbox: InboxPayload;
      /** The selected subject's detail, when the URL names one the server has a view for. */
      subject: SubjectDetail | null;
    }
  | { ready: false; message: string };

/** What the page renders on the server for the view the URL names, before the client store takes over. */
export async function loadShell(url: UrlState): Promise<ShellData> {
  try {
    const ctx = await getCtx();
    const inbox = readInbox(ctx, url.section === "hidden");
    const subject = url.selectedKey ? readSubject(ctx, url.selectedKey) : null;
    return { ready: true, status: readStatus(ctx), url, inbox, subject };
  } catch (err) {
    if (err instanceof NotReadyError) return { ready: false, message: err.message };
    throw err;
  }
}

import type { Database } from "bun:sqlite";
import { type } from "arktype";
import type { InboxRow, SubjectKey } from "../../core/index.ts";
import { META } from "../../core/meta-keys.ts";
import { isValidStateOp, MAX_STATE_KEYS, type StateOp } from "../../core/state.ts";
import { setMeta } from "../../store/meta.ts";
import { applyStateOps, undoStateOp } from "../../store/state-ops.ts";
import { getSubject } from "../../store/subjects.ts";
import { latestChangeSeq } from "../../store/views.ts";
import { mergeUndoHints, parseWorkstreamOpRecord } from "../../store/workstream-ops.ts";
import { getWorkstream, type StoredWorkstream } from "../../store/workstreams.ts";
import { readBody } from "../body.ts";
import type { ServerCtx } from "../ctx.ts";
import {
  afterWorkstreamOp,
  deriveNow,
  type WorkstreamSnapshot,
  workstreamIdsOf,
} from "./derive-now.ts";

export const MAX_KEYS = MAX_STATE_KEYS;

export interface StateRequest {
  keys: SubjectKey[];
  op: StateOp;
}

export interface StateResponse {
  opId: number;
  outboxIds: number[];
  rows: Record<SubjectKey, InboxRow>;
  /** The change seq after the op, so the client can skip server-rendered seeds read before it. */
  seq: number;
}

export type UndoResponse =
  | {
      result: "undone";
      githubApplied: number;
      rows: Record<SubjectKey, InboxRow>;
      seq: number;
      /** Present when the undone op was a workstream op. */
      workstreams?: Record<string, WorkstreamSnapshot | null>;
    }
  | { result: "superseded" | "alreadyUndone" | "notFound" };

const stateRequest = type({
  keys: type("string > 0")
    .array()
    .atLeastLength(1)
    .atMostLength(MAX_KEYS)
    .pipe((keys) => [...new Set(keys)]),
  op: type("unknown").narrow((op, ctx): op is StateOp => isValidStateOp(op) || ctx.mustBe("a valid state op")),
});

const undoRequest = type({ opId: "number.integer >= 1" });

export async function stateHandler(req: Request, ctx: ServerCtx): Promise<Response> {
  const parsed: StateRequest | Response = await readBody(req, stateRequest);
  if (parsed instanceof Response) return parsed;
  const db = ctx.writeDb();
  const unknown = parsed.keys.filter((k) => !getSubject(db, k));
  if (unknown.length > 0) {
    return Response.json({ error: "not_found", keys: unknown }, { status: 404 });
  }
  const { opId, outboxIds } = applyStateOps(db, parsed.keys, parsed.op, ctx.now().toISOString());
  const rows = deriveNow(ctx, db, parsed.keys);
  const body: StateResponse = { opId, outboxIds, rows, seq: latestChangeSeq(db) };
  return Response.json(body);
}

/** Subject keys an op touched: the keys of its stored previous states. */
function opKeys(db: Database, opId: number): SubjectKey[] {
  const row = db
    .query<{ key: string }, [number]>(
      "SELECT e.key AS key FROM state_ops s, json_each(s.prev_json) e WHERE s.id = ?",
    )
    .all(opId);
  return row.map((r) => r.key);
}

export async function undoHandler(req: Request, ctx: ServerCtx): Promise<Response> {
  const parsed = await readBody(req, undoRequest);
  if (parsed instanceof Response) return parsed;
  const { opId } = parsed;
  const db = ctx.writeDb();
  const opRow = db
    .query<{ op_json: string; prev_json: string }, [number]>("SELECT op_json, prev_json FROM state_ops WHERE id = ?")
    .get(opId);
  const wsRecord = opRow ? parseWorkstreamOpRecord(opRow.op_json) : null;
  const before = wsRecord
    ? workstreamIdsOf(wsRecord)
        .map((id) => getWorkstream(db, id))
        .filter((ws): ws is StoredWorkstream => ws !== undefined)
    : [];
  const keys = wsRecord ? [] : opKeys(db, opId);
  const result = undoStateOp(db, opId, ctx.now().toISOString());
  let res: UndoResponse;
  switch (result.kind) {
    case "undone": {
      if (wsRecord) {
        const hints = opRow && wsRecord.op.kind === "merge" ? mergeUndoHints(opRow.prev_json) : [];
        const effects = afterWorkstreamOp(ctx, db, wsRecord, before, hints);
        res = { result: "undone", githubApplied: result.githubApplied, ...effects, seq: latestChangeSeq(db) };
      } else {
        const rows = deriveNow(ctx, db, keys);
        res = { result: "undone", githubApplied: result.githubApplied, rows, seq: latestChangeSeq(db) };
      }
      return Response.json(res);
    }
    case "notFound":
      res = { result: "notFound" };
      return Response.json(res, { status: 404 });
    case "superseded":
    case "alreadyUndone":
      res = { result: result.kind };
      return Response.json(res, { status: 409 });
  }
}

/** Asks the worker to poll on its next tick. */
export async function refreshHandler(_req: Request, ctx: ServerCtx): Promise<Response> {
  const now = ctx.now().toISOString();
  setMeta(ctx.writeDb(), META.pollRequestedAt, now, now);
  return Response.json({ requestedAt: now }, { status: 202 });
}

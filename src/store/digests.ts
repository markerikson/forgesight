import type { Database } from "bun:sqlite";
import type { InboxRow } from "../core/pipeline/types.ts";
import { jsonList } from "./rows.ts";

/** Inbox rows of `repo` in every section whose activity is at or after `since`. */
export function repoRowsSince(db: Database, repo: string, since: string): InboxRow[] {
  return db
    .query<{ row_json: string }, [string, string]>(
      "SELECT row_json FROM subject_views WHERE repo = ? AND sort_at >= ? ORDER BY sort_at DESC",
    )
    .all(repo, since)
    .map((r) => JSON.parse(r.row_json) as InboxRow);
}

/** When each subject was last marked Done, for the subjects that have been. */
export function doneTimes(db: Database, keys: readonly string[]): Map<string, string> {
  const rows = db
    .query<{ subject_key: string; done_at: string }, [string]>(
      `SELECT subject_key, done_at FROM item_state
       WHERE done_at IS NOT NULL AND subject_key IN (SELECT value FROM json_each(?))`,
    )
    .all(jsonList([...keys]));
  return new Map(rows.map((r) => [r.subject_key, r.done_at]));
}

/**
 * PR descriptions by subject key: the fetched subject's body, else the text stored for
 * workstream summaries.
 */
export function prBodies(db: Database, repo: string, keys: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const rows = db
    .query<{ subject_key: string; body: string | null }, [string]>(
      `SELECT subject_key, json_extract(raw_json, '$.body') AS body FROM subjects
       WHERE subject_key IN (SELECT value FROM json_each(?))`,
    )
    .all(jsonList([...keys]));
  for (const r of rows) if (typeof r.body === "string" && r.body.trim()) out.set(r.subject_key, r.body);
  const missing = keys.filter((k) => !out.has(k));
  if (missing.length === 0) return out;
  const numbers = missing.flatMap((k) => {
    const n = Number(k.slice(k.lastIndexOf("#") + 1));
    return Number.isInteger(n) ? [n] : [];
  });
  const texts = db
    .query<{ number: number; body: string }, [string, string]>(
      "SELECT number, body FROM pr_texts WHERE repo = ? AND number IN (SELECT value FROM json_each(?))",
    )
    .all(repo, JSON.stringify(numbers));
  for (const t of texts) if (t.body.trim()) out.set(`${repo}#${t.number}`, t.body);
  return out;
}

// App URL paths for subjects and workstreams, shared by the server, the client and the route schema.
import { groupKey } from "../core/inbox.ts";

const SUBJECT_KEY = /^([^/]+)\/([^#@/]+)([#@])(.+)$/;
/** A stored workstream (`owner/repo:ws:12`) or a repo's new-issues group (`new-issues:owner/repo`). */
const WORKSTREAM_ID = /^(?:[^/:]+\/[^/:]+:ws:\d+|new-issues:[^/:]+\/[^/:]+)$/;
const WORKSTREAM_KEY_PREFIX = groupKey("");

/** `owner/repo#123` → `owner/repo/123`; `owner/repo@<threadId>` → `owner/repo/@<threadId>`. */
export function subjectPath(key: string): string {
  const match = SUBJECT_KEY.exec(key);
  if (!match) throw new Error(`Bad subject key: ${key}`);
  const [, owner = "", repo = "", sep, rest = ""] = match;
  const last = sep === "#" ? rest : `@${rest}`;
  return [owner, repo, last].map(encodeSegment).join("/");
}

/**
 * The ref segment of a subject path: a PR or issue number, or `@<threadId>`. Returns the part of the subject key after
 * `<owner>/<repo>` (`#12` or `@t9`), or null for anything else.
 */
export function parseSubjectRef(segment: string): string | null {
  if (/^\d+$/.test(segment)) return `#${segment}`;
  if (segment.startsWith("@") && segment.length > 1) return segment;
  return null;
}

/** A workstream id from the segments after `/ws/`, or null when they do not form one. */
export function parseWorkstreamSegments(segments: readonly string[]): string | null {
  const id = segments.join("/");
  return WORKSTREAM_ID.test(id) ? id : null;
}

/** `/ws/owner/repo:ws:12` or `/ws/new-issues:owner/repo`: the workstream id is the rest of the path. */
export function workstreamPath(id: string): string {
  return `/ws/${id.split("/").map(encodeSegment).join("/")}`;
}

/** Keeps `:` and `@` readable; neither needs escaping in a path segment. */
function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replaceAll("%3A", ":").replaceAll("%40", "@");
}

/** The app path that selects list key `key` (a subject key or `workstream:<id>`); `/` for none. */
export function pathForSelection(key: string | null): string {
  if (key === null) return "/";
  if (key.startsWith(WORKSTREAM_KEY_PREFIX)) {
    const id = key.slice(WORKSTREAM_KEY_PREFIX.length);
    return WORKSTREAM_ID.test(id) ? workstreamPath(id) : "/";
  }
  return SUBJECT_KEY.test(key) ? `/${subjectPath(key)}` : "/";
}

/** The list key an app path selects, or null for `/` and any path that names nothing. */
export function selectionForPath(pathname: string): string | null {
  const parts = pathname.split("/").filter((part) => part !== "");
  let decoded: string[];
  try {
    decoded = parts.map(decodeURIComponent);
  } catch {
    return null;
  }
  if (decoded[0] === "ws" && decoded.length > 1) {
    const id = parseWorkstreamSegments(decoded.slice(1));
    if (id !== null) return groupKey(id);
  }
  if (decoded.length !== 3) return null;
  const [owner = "", repo = "", segment = ""] = decoded;
  const ref = parseSubjectRef(segment);
  return ref === null ? null : `${owner}/${repo}${ref}`;
}

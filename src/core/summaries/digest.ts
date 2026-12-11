import type { DigestArea } from "../config.ts";
import { isDoneQuiet } from "../inbox.ts";
import type { InboxRow } from "../pipeline/types.ts";
import { fnv1a64 } from "./hash.ts";
import { type DigestAreaNote, type DigestOutput, REPO_DIGEST_SCHEMA } from "./schema.ts";
import type { MemberState, SummaryRequest } from "./workstream.ts";

/** Bump when the prompt or output shape changes; it is part of the input hash. */
export const DIGEST_PROMPT_VERSION = 2;

/** Input characters allowed before excerpts are dropped and runs of similar PRs collapsed. */
export const DIGEST_INPUT_BUDGET = 150_000;
export const EXCERPT_CHARS = 220;
/** Room for the themes plus up to `MINE_MAX` area notes. */
export const DIGEST_MAX_TOKENS = 4096;
/** Model-written "In your areas" notes per digest. Unconfirmed strong matches are listed besides. */
export const MINE_MAX = 8;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
export const HIDDEN_MIN_WINDOW_MS = 6 * HOUR_MS;
export const HIDDEN_MAX_WINDOW_MS = 7 * DAY_MS;
const HIDDEN_DEFAULT_WINDOW_MS = DAY_MS;
export const PERSON_DAYS = [1, 3, 7] as const;
export type PersonDays = (typeof PERSON_DAYS)[number];

export type DigestScope =
  | { kind: "hidden"; repo: string }
  | { kind: "person"; repo: string; login: string }
  | { kind: "week"; repo: string };

export function digestScopeKey(scope: DigestScope): string {
  switch (scope.kind) {
    case "hidden":
      return `${scope.repo}:hidden`;
    case "person":
      return `${scope.repo}:person:${scope.login}`;
    case "week":
      return `${scope.repo}:week`;
  }
}

export function parseDigestScopeKey(key: string): DigestScope | null {
  const m = /^([^\s:/]+\/[^\s:/]+):(hidden|week|person:([^\s:]+))$/.exec(key);
  if (!m) return null;
  const repo = m[1] as string;
  if (m[2] === "hidden") return { kind: "hidden", repo };
  if (m[2] === "week") return { kind: "week", repo };
  return { kind: "person", repo, login: m[3] as string };
}

function floorTo(ms: number, unit: number): number {
  return Math.floor(ms / unit) * unit;
}

/**
 * Start of the window a digest covers, rounded down so nearby requests share a digest.
 * Hidden: since the reader last looked, at least 6 hours and at most 7 days back.
 * Person: 1, 3 or 7 days back to the start of a UTC day. Week: 7 days back.
 */
export function digestWindowStart(
  scope: DigestScope,
  now: Date,
  options: { since?: string | null; days?: number | null } = {},
): string {
  const nowMs = now.getTime();
  if (scope.kind === "hidden") {
    const parsed = options.since ? Date.parse(options.since) : Number.NaN;
    const since = Number.isFinite(parsed) ? parsed : nowMs - HIDDEN_DEFAULT_WINDOW_MS;
    const clamped = Math.max(nowMs - HIDDEN_MAX_WINDOW_MS, Math.min(since, nowMs - HIDDEN_MIN_WINDOW_MS));
    return new Date(floorTo(clamped, HOUR_MS)).toISOString();
  }
  if (scope.kind === "person") {
    const days = PERSON_DAYS.find((d) => d === options.days) ?? 3;
    return new Date(floorTo(nowMs - days * DAY_MS, DAY_MS)).toISOString();
  }
  return new Date(floorTo(nowMs - 7 * DAY_MS, HOUR_MS)).toISOString();
}

/**
 * PR rows the scope covers, newest activity after `since`. Hidden matches the Hidden list: it
 * leaves out PRs their authors closed and rows marked Done with no activity since (`doneAt`).
 */
export function selectDigestRows(
  scope: DigestScope,
  rows: readonly InboxRow[],
  since: string,
  doneAt: ReadonlyMap<string, string> = new Map(),
): InboxRow[] {
  const sinceMs = Date.parse(since);
  const login = scope.kind === "person" ? scope.login.toLowerCase() : null;
  return rows.filter((row) => {
    if (row.kind !== "pr" || row.number === null || row.repo !== scope.repo) return false;
    if (!(Date.parse(row.sortAt) > sinceMs)) return false;
    if (scope.kind === "hidden") {
      return (
        row.section === "hidden" &&
        !row.reasons.includes("closedByAuthor") &&
        !isDoneQuiet(row, doneAt.get(row.key) ?? null)
      );
    }
    if (login !== null) return row.author?.toLowerCase() === login;
    return true;
  });
}

export function prStateOf(row: Pick<InboxRow, "merged" | "state">): MemberState {
  if (row.merged || row.state === "MERGED") return "merged";
  return row.state === "CLOSED" ? "closed" : "open";
}

export interface DigestPrInput {
  number: number;
  title: string;
  author: string | null;
  state: MemberState;
  draft: boolean;
  /** Raw PR description. */
  body: string | null;
  workstreamId: string | null;
}

export interface DigestWorkstreamInput {
  id: string;
  name: string;
  open: boolean;
  /** Generated summary text; null when none exists yet. */
  summary: string | null;
  status: string | null;
  /** Input hash of the summary, so a new summary changes the digest's hash. */
  summaryHash: string | null;
}

export interface DigestInput {
  scope: DigestScope;
  since: string;
  prs: readonly DigestPrInput[];
  workstreams: readonly DigestWorkstreamInput[];
  areas: readonly DigestArea[];
}

export interface DigestPrRef {
  number: number;
  state: MemberState;
  title: string;
}

export interface DigestCandidate {
  pr: number;
  area: string;
  /** Strong matches are shown even when the model leaves them out. */
  strong: boolean;
}

/** Facts about the input that the worker and the UI need besides the prompt. */
export interface DigestMeta {
  scopeKey: string;
  since: string;
  prs: DigestPrRef[];
  candidates: DigestCandidate[];
  areas: { id: string; label: string }[];
}

export interface DigestRequest extends SummaryRequest {
  meta: DigestMeta;
}

export interface DigestAreaItem extends DigestAreaNote {
  /** False when the model did not list a strong keyword match; it is shown anyway. */
  confirmed: boolean;
}

/** What is saved in `summaries.output_json` for a digest. */
export interface StoredDigest extends Omit<DigestOutput, "mine"> {
  mine: DigestAreaItem[];
  scopeKey: string;
  since: string;
  prs: DigestPrRef[];
  areas: { id: string; label: string }[];
}

export const DIGEST_SYSTEM = `You write a short digest for a senior engineer who maintains this repo but does not review these PRs one by one.
He wants to know what changed in the window and the intent behind the work, grouped by theme, not a PR-by-PR list.
PR bodies are often written by coding agents (marked with 🤖); treat them as accurate descriptions of the diff, but skip boilerplate.
Rules:
- "headline": one sentence on what the work was about. Do not count PRs (the reader already sees the counts) and do not use the word "window".
- 1 to 6 themes; use fewer when there are only a few PRs. Each theme: a short title, "why" (one sentence on the intent behind the work), "landed" (what merged PRs changed), "inProgress" (what open PRs propose). When a theme has no merged PRs, "landed" is the empty string ""; when it has no open PRs, "inProgress" is "". Never write a sentence saying nothing merged or nothing is open.
- PRs are listed under MERGED, STILL OPEN or CLOSED headings. "landed" may only describe PRs from the MERGED list; "inProgress" only PRs from STILL OPEN. Closed PRs were abandoned or replaced; mention them only if the replacement matters.
- keyPrs: up to 4 PR numbers per theme, copied from the input. Each PR goes in at most one theme's keyPrs. Do not list ranges or every PR.
- Plain language. No hype, no adjectives like "significant" or "comprehensive".
- "notable": at most 3 PRs a maintainer would plausibly want to look at: behavior changes to shared code, protocol or API changes, removed features, risky migrations. Pick a PR only for what its title or description says it does; do not guess at effects or risks the PR text does not mention. "why" says what the PR changes and what that affects, in one sentence. Leave it empty if nothing qualifies. Test-only changes never qualify: adding, skipping, moving or fixing test cases, recordings or fixtures.`;

const PERSON_RULE = "- This digest covers one person's work. Write about the work; do not name them in every sentence.";

function areasRules(areas: readonly DigestArea[]): string {
  const list = areas.map((a) => `- ${a.id} (${a.label}): ${a.describe}`).join("\n");
  return `- "mine": the reader owns these areas:
${list}
  PRs tagged like [${areas[0]?.id ?? "area"}?] may belong to one. For each tagged PR that is really about that area, add {pr, area, why}; "why" is one line describing what the PR changes. Never mention tags, excerpts or missing information. At most ${MINE_MAX} entries; pick the ones that change the most. Leave out tagged PRs that only mention a keyword in passing. Never add untagged PRs. Leave it empty if none qualify.`;
}

export function digestSystemPrompt(scope: DigestScope, areas: readonly DigestArea[]): string {
  const extra: string[] = [];
  if (scope.kind === "person") extra.push(PERSON_RULE);
  extra.push(areas.length > 0 ? areasRules(areas) : '- "mine": always empty.');
  return `${DIGEST_SYSTEM}\n${extra.join("\n")}`;
}

const TEMPLATE_LINES = [
  /^What is this change\?$/,
  /^How will you know .*$/,
  /^Did you add tests for this change\?$/,
  /^If not, why not\?.*$/,
  /^Common reasons.*$/,
  /^-{3,}$/,
  /^- \[[ xX]\] .*$/,
  /^What Linear issues does this resolve\?$/,
  /^Fixes https:\/\/linear\.app\/\S*$/,
];

/** The `# Summary` section of a PR description, or the description without the PR template. */
export function bodySummary(body: string): string {
  const clean = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^\s*🤖\s*/u, "")
    .split(/\r?\n/)
    .filter((line) => !TEMPLATE_LINES.some((re) => re.test(line.trim())))
    .join("\n");
  const section = /(?:^|\n)#+\s*Summary\s*\n([\s\S]*?)(?=\n#+\s|$)/.exec(clean);
  return (section?.[1] ?? clean).trim();
}

/** One line of at most `max` characters from a PR description. */
export function summaryExcerpt(body: string, max = EXCERPT_CHARS): string {
  const flat = bodySummary(body).replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max).trimEnd()}…`;
}

/** Areas whose keywords match the PR's title or description summary. Strong matches win over weak ones. */
export function areaCandidates(pr: Pick<DigestPrInput, "number" | "title" | "body">, areas: readonly DigestArea[]): DigestCandidate[] {
  const text = `${pr.title}\n${pr.body ? bodySummary(pr.body) : ""}`;
  return areas.flatMap((area): DigestCandidate[] => {
    if (area.strong.some((re) => re.test(text))) return [{ pr: pr.number, area: area.id, strong: true }];
    if (area.weak.some((re) => re.test(text))) return [{ pr: pr.number, area: area.id, strong: false }];
    return [];
  });
}

const TEST_CASE_PREFIXES = ["chromium-recording:", "node-recording:", "cases:"];

function titlePrefix(title: string): string | null {
  const m = /^([^:\s][^:]{0,39}):\s/.exec(title.trim());
  return m ? (m[1] as string) : null;
}

function isTestCase(title: string): boolean {
  const lower = title.trim().toLowerCase();
  return TEST_CASE_PREFIXES.some((p) => lower.startsWith(p));
}

interface Line {
  pr: DigestPrInput;
  tags: string;
  excerpt: string | null;
  /** Set on the first PR of a collapsed run; the rest of the run is not printed. */
  collapsed?: { count: number; prefix: string };
  hidden?: boolean;
}

const HEADINGS: Record<MemberState, string> = {
  merged: "MERGED in the window",
  open: "STILL OPEN",
  closed: "CLOSED without merging",
};
const ORDER: MemberState[] = ["merged", "open", "closed"];

function windowLabel(since: string): string {
  return `${since.slice(0, 16)}Z`;
}

function scopeLine(scope: DigestScope): string {
  if (scope.kind === "hidden") return "Scope: PRs in the Hidden section (activity that did not need the reader)";
  if (scope.kind === "person") return `Author: ${scope.login}`;
  return "Scope: all PR activity in the repo";
}

function render(
  input: DigestInput,
  lines: readonly Line[],
  wsLines: readonly string[],
  wsNames: ReadonlyMap<string, string>,
): string {
  const counts = { merged: 0, open: 0, closed: 0 };
  for (const l of lines) counts[l.pr.state] += 1;
  const out = [
    `Repo: ${input.scope.repo}`,
    `Window: since ${windowLabel(input.since)}`,
    scopeLine(input.scope),
    `${lines.length} PRs had activity: ${counts.merged} merged, ${counts.open} open, ${counts.closed} closed.`,
  ];
  if (wsLines.length > 0) out.push("", "# Workstreams (open stacks) touched in the window", ...wsLines);
  for (const state of ORDER) {
    const group = lines.filter((l) => l.pr.state === state);
    if (group.length === 0) continue;
    out.push("", `# ${HEADINGS[state]} (${group.length})`);
    for (const l of group) {
      if (l.hidden) continue;
      const author = l.pr.author ?? "unknown";
      const draft = l.pr.draft && state === "open" ? " [draft]" : "";
      const ws = l.pr.workstreamId !== null ? wsNames.get(l.pr.workstreamId) : undefined;
      const wsTag = ws ? ` [workstream "${ws}"]` : "";
      out.push(`- #${l.pr.number} ${author}: ${l.pr.title.trim()}${draft}${wsTag}${l.tags}`);
      if (l.excerpt) out.push(`  ${l.excerpt}`);
      if (l.collapsed) out.push(`- ${l.collapsed.count} more "${l.collapsed.prefix}" PRs by ${author}`);
    }
  }
  return out.join("\n");
}

/** Collapses runs of 3 or more untagged PRs with the same state, author and title prefix to one line plus a count. */
function collapseRuns(lines: Line[]): void {
  const runs = new Map<string, Line[]>();
  for (const l of lines) {
    const prefix = titlePrefix(l.pr.title);
    if (prefix === null || l.tags !== "") continue;
    const id = `${l.pr.state}\u0000${l.pr.author ?? ""}\u0000${prefix.toLowerCase()}`;
    runs.set(id, [...(runs.get(id) ?? []), l]);
  }
  for (const run of runs.values()) {
    if (run.length < 3) continue;
    const [first, ...rest] = run as [Line, ...Line[]];
    first.collapsed = { count: rest.length, prefix: titlePrefix(first.pr.title) as string };
    for (const l of rest) l.hidden = true;
  }
}

/**
 * Builds the digest prompt. PR counts come from code. Members of open workstreams that have a
 * summary are tagged with the workstream instead of carrying an excerpt. Over the budget, excerpts
 * are dropped (closed, merged test cases, other merged, open), then runs of similar PRs collapse.
 * The hash covers PR numbers, states and draft flags, the window and the workstream summaries,
 * so pushes and description edits do not make a new digest but merges do.
 */
export function buildDigestRequest(input: DigestInput, budget = DIGEST_INPUT_BUDGET): DigestRequest {
  const system = digestSystemPrompt(input.scope, input.areas);
  const scopeKey = digestScopeKey(input.scope);
  const prs = [...input.prs].sort((a, b) => b.number - a.number);
  const usedWs = new Set(prs.flatMap((p) => (p.workstreamId !== null ? [p.workstreamId] : [])));
  const workstreams = input.workstreams.filter((w) => w.open && w.summary !== null && usedWs.has(w.id));
  const wsNames = new Map(workstreams.map((w) => [w.id, w.name]));
  const wsLines = workstreams.map(
    (w) => `- "${w.name}": ${(w.summary ?? "").trim()}${w.status ? ` Status: ${w.status.trim()}` : ""}`,
  );

  const candidates = prs.flatMap((p) => areaCandidates(p, input.areas));
  const lines: Line[] = prs.map((pr) => {
    const mine = candidates.filter((c) => c.pr === pr.number).map((c) => `${c.area}?`);
    const inWs = pr.workstreamId !== null && wsNames.has(pr.workstreamId);
    const excerpt = !inWs && pr.body ? summaryExcerpt(pr.body) : "";
    return { pr, tags: mine.length > 0 ? ` [${mine.join(", ")}]` : "", excerpt: excerpt || null };
  });

  const dropOrder: ((l: Line) => boolean)[] = [
    (l) => l.pr.state === "closed",
    (l) => l.pr.state === "merged" && isTestCase(l.pr.title),
    (l) => l.pr.state === "merged",
    (l) => l.pr.state === "open",
  ];
  let user = render(input, lines, wsLines, wsNames);
  for (const drop of dropOrder) {
    if (user.length <= budget) break;
    for (const l of lines) if (drop(l)) l.excerpt = null;
    user = render(input, lines, wsLines, wsNames);
  }
  if (user.length > budget) {
    collapseRuns(lines);
    user = render(input, lines, wsLines, wsNames);
  }

  const inputHash = fnv1a64(
    JSON.stringify([
      DIGEST_PROMPT_VERSION,
      REPO_DIGEST_SCHEMA,
      system,
      scopeKey,
      input.since,
      prs.map((p) => [p.number, p.state, p.draft]),
      workstreams.map((w) => [w.id, w.summaryHash]).sort(),
    ]),
  );

  return {
    promptVersion: DIGEST_PROMPT_VERSION,
    system,
    user,
    schemaName: REPO_DIGEST_SCHEMA,
    inputHash,
    meta: {
      scopeKey,
      since: input.since,
      prs: prs.map((p) => ({ number: p.number, state: p.state, title: p.title })),
      candidates,
      areas: input.areas.map((a) => ({ id: a.id, label: a.label })),
    },
  };
}

const MAX_THEMES = 6;
const MAX_KEY_PRS = 4;
const MAX_NOTABLE = 3;

const NOTHING_TEXT =
  /^(none|n\/a|-|nothing|(nothing|none of|no (prs?|pull requests?|changes?|work))\b[^.]{0,60}\b(merged|landed|open|in progress)\b[^.]*)\.?$/i;

/** Treats filler like "None." or "No PRs merged." as an empty field. */
function emptyIfNothing(text: string): string {
  const t = text.trim();
  return NOTHING_TEXT.test(t) ? "" : t;
}

/**
 * Keeps only PR numbers from the input, caps list lengths, keeps area picks the input tagged,
 * and adds strong keyword matches the model left out.
 */
export function finishDigest(output: DigestOutput, meta: DigestMeta): StoredDigest {
  const known = new Set(meta.prs.map((p) => p.number));
  const titles = new Map(meta.prs.map((p) => [p.number, p.title]));
  const used = new Set<number>();
  const themes = output.themes.slice(0, MAX_THEMES).map((t) => {
    const keyPrs = [...new Set(t.keyPrs)]
      .filter((n) => known.has(n) && !used.has(n))
      .slice(0, MAX_KEY_PRS);
    for (const n of keyPrs) used.add(n);
    return {
      title: t.title.trim(),
      why: t.why.trim(),
      landed: emptyIfNothing(t.landed),
      inProgress: emptyIfNothing(t.inProgress),
      keyPrs,
    };
  });
  const notable = output.notable
    .filter((n) => known.has(n.pr) && !isTestCase(titles.get(n.pr) ?? ""))
    .slice(0, MAX_NOTABLE)
    .map((n) => ({ pr: n.pr, why: n.why.trim() }));
  const mine: DigestAreaItem[] = [];
  const seen = new Set<string>();
  for (const m of output.mine) {
    const c = meta.candidates.find((x) => x.pr === m.pr && x.area === m.area) ??
      meta.candidates.find((x) => x.pr === m.pr);
    if (!c || seen.has(`${c.pr}:${c.area}`) || mine.length >= MINE_MAX) continue;
    seen.add(`${c.pr}:${c.area}`);
    mine.push({ pr: c.pr, area: c.area, why: m.why.trim(), confirmed: true });
  }
  for (const c of meta.candidates) {
    if (!c.strong || seen.has(`${c.pr}:${c.area}`)) continue;
    seen.add(`${c.pr}:${c.area}`);
    mine.push({ pr: c.pr, area: c.area, why: "", confirmed: false });
  }
  return {
    headline: output.headline.trim(),
    themes,
    notable,
    mine,
    scopeKey: meta.scopeKey,
    since: meta.since,
    prs: meta.prs,
    areas: meta.areas,
  };
}

/** Plain-text form for `summaries.text`. */
export function renderDigestText(digest: StoredDigest): string {
  const parts = [digest.headline];
  for (const t of digest.themes) {
    const prs = t.keyPrs.length > 0 ? ` (${t.keyPrs.map((n) => `#${n}`).join(", ")})` : "";
    parts.push(
      [`${t.title}${prs}`, t.why, t.landed && `Landed: ${t.landed}`, t.inProgress && `In progress: ${t.inProgress}`]
        .filter(Boolean)
        .join("\n"),
    );
  }
  if (digest.mine.length > 0) {
    parts.push(`In your areas:\n${digest.mine.map((m) => `#${m.pr} [${m.area}] ${m.why}`.trimEnd()).join("\n")}`);
  }
  if (digest.notable.length > 0) {
    parts.push(`Worth a look:\n${digest.notable.map((n) => `#${n.pr} ${n.why}`).join("\n")}`);
  }
  return parts.join("\n\n");
}

/**
 * Whether a cached digest still describes the current PR set closely enough to show as is:
 * same window, every cached PR still in it, and at most 10% of the current PRs new or changed.
 */
export function digestReuse(
  cached: Pick<StoredDigest, "since" | "prs">,
  current: Pick<DigestMeta, "since" | "prs">,
): { reusable: boolean; newerCount: number } {
  const now = new Map(current.prs.map((p) => [p.number, p.state]));
  const before = new Map(cached.prs.map((p) => [p.number, p.state]));
  const newer = current.prs.filter((p) => before.get(p.number) !== p.state).length;
  const subset = cached.prs.every((p) => now.has(p.number));
  const reusable = cached.since === current.since && subset && newer <= current.prs.length * 0.1;
  return { reusable, newerCount: newer };
}

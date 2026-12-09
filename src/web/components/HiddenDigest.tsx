import { useEffect, useState } from "react";
import type { StoredDigest } from "../../core/summaries/digest.ts";
import type { DigestResponse } from "../../server/handlers/digests.ts";
import { relativeTime } from "../format.ts";
import { useNow } from "../hooks/useNow.ts";
import { useGetDigestQuery, useRefreshDigestMutation } from "../store/api.ts";
import { useAppDispatch } from "../store/hooks.ts";
import { navigate, selectSubject } from "../store/view.ts";
import styles from "./HiddenDigest.module.css";

/** While a digest is being written, re-read it this often in case the live update is missed. */
const PENDING_POLL_MS = 5_000;

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeFlag(key: string, value: boolean): void {
  try {
    if (value) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch {
    // Storage can be unavailable; the flag then lasts until the page reloads.
  }
}

/** A per-browser on/off setting, false during SSR and hydration. */
function useStoredFlag(key: string): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(false);
  useEffect(() => setValue(readFlag(key)), [key]);
  const set = (next: boolean) => {
    writeFlag(key, next);
    setValue(next);
  };
  return [value, set];
}

/** Seconds since `iso`, ticking each second while `active`. */
function useElapsed(iso: string | null, active: boolean): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [active]);
  if (!iso || !active) return null;
  return Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
}

function timeOfDay(iso: string): string {
  const at = new Date(iso);
  const sameDay = new Date().toDateString() === at.toDateString();
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return sameDay ? time : `${at.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

function ageText(iso: string, now: number): string {
  const age = relativeTime(iso, now);
  return age === "now" ? "just now" : `${age} ago`;
}

interface Props {
  repo: string;
  /** When the Hidden view was last open. */
  since: string;
  /** The "N PRs merged since …" line, which carries the Summarize button. */
  activity: string;
}

/**
 * The activity line of the Hidden section, and below it a model-written digest of the Hidden PRs
 * since the last visit. The first digest for a repo waits for the Summarize button; after that
 * each visit asks for one, and the previous digest stays visible while a new one is written.
 */
export function HiddenDigest({ repo, since, activity }: Props) {
  const scope = `${repo}:hidden`;
  const [auto, setAuto] = useStoredFlag(`forgesight.digestAuto.${repo}`);
  const [expanded, setExpanded] = useStoredFlag(`forgesight.digestExpanded.${repo}`);
  const [polling, setPolling] = useState(false);
  const { data } = useGetDigestQuery(
    { scope, since, ifNeeded: auto },
    { pollingInterval: polling ? PENDING_POLL_MS : 0 },
  );
  const [refresh, { isLoading: refreshing }] = useRefreshDigestMutation();
  const pending = data?.state === "queued" || data?.state === "running";
  useEffect(() => setPolling(pending), [pending]);

  const available = data !== undefined && data.state !== "disabled" && data.state !== "empty";
  const summarize = () => {
    setAuto(true);
    void refresh({ scope, since });
  };

  return (
    <>
      <p className={styles.activity}>
        {activity}
        {available && !auto && (
          <button type="button" className={styles.linkButton} onClick={summarize}>
            Summarize
          </button>
        )}
      </p>
      {available && auto && (
        <DigestBlock
          data={data}
          repo={repo}
          expanded={expanded}
          onExpand={setExpanded}
          refreshing={refreshing}
          onRefresh={() => void refresh({ scope, since })}
          onHide={() => setAuto(false)}
        />
      )}
    </>
  );
}

interface BlockProps {
  data: DigestResponse;
  repo: string;
  expanded: boolean;
  onExpand: (expanded: boolean) => void;
  refreshing: boolean;
  onRefresh: () => void;
  onHide: () => void;
}

function DigestBlock({ data, repo, expanded, onExpand, refreshing, onRefresh, onHide }: BlockProps) {
  const now = useNow();
  const pending = data.state === "queued" || data.state === "running";
  const elapsed = useElapsed(data.pendingSince, pending);
  const digest = data.digest;

  const actions = (
    <span className={styles.actions}>
      <button type="button" className={styles.linkButton} onClick={onRefresh} disabled={pending || refreshing}>
        Refresh
      </button>
      <button type="button" className={styles.linkButton} onClick={onHide} title="Stop summarizing this repo">
        Hide
      </button>
    </span>
  );

  if (!digest) {
    let text: string;
    if (pending) text = `Summarizing ${data.prCount} PRs…${elapsed !== null ? ` ${elapsed}s` : ""}`;
    else if (data.state === "budget") text = "No summary: today's LLM spending cap is reached.";
    else if (data.state === "failed") text = `The summary failed${data.error ? `: ${data.error}` : "."}`;
    else text = `${data.prCount} PRs not summarized yet.`;
    return (
      <section className={styles.block} aria-label="Summary">
        <div className={styles.header}>
          <span className={styles.meta}>{text}</span>
          {actions}
        </div>
      </section>
    );
  }

  const status: string[] = [];
  if (pending) status.push(`updating…${elapsed !== null ? ` ${elapsed}s` : ""}`);
  else if (data.state === "budget" && !data.current) status.push("out of date, daily LLM cap reached");
  else if (data.state === "failed") status.push("update failed");
  else if (!data.current) status.push("out of date");
  if (data.current && data.newerCount > 0) status.push(`${data.newerCount} newer PRs not included`);

  return (
    <section className={styles.block} aria-label="Summary">
      <div className={styles.header}>
        <span className={styles.meta}>
          Summary of {digest.prs.length} PRs · since {timeOfDay(digest.since)}
          {data.generatedAt && now !== null && ` · ${ageText(data.generatedAt, now)}`}
          {status.length > 0 && <span className={styles.status}> · {status.join(" · ")}</span>}
        </span>
        {actions}
      </div>
      <p className={expanded ? styles.headline : styles.headlineClamped}>{digest.headline}</p>
      {expanded && <DigestDetails digest={digest} repo={repo} />}
      <button type="button" className={styles.linkButton} onClick={() => onExpand(!expanded)}>
        {expanded ? "Show less" : "Show more"}
      </button>
    </section>
  );
}

/** Selects the PR's row when it is listed, else opens it on GitHub. */
function PrLink({ repo, number, title }: { repo: string; number: number; title?: string }) {
  const dispatch = useAppDispatch();
  const open = () => {
    const found = dispatch(navigate(selectSubject(`${repo}#${number}`)));
    if (!found) window.open(`https://github.com/${repo}/pull/${number}`, "_blank", "noopener");
  };
  return (
    <button type="button" className={styles.pr} onClick={open} title={title || undefined}>
      #{number}
    </button>
  );
}

interface PrListProps {
  repo: string;
  numbers: number[];
  titleOf: (n: number) => string;
}

function PrList({ repo, numbers, titleOf }: PrListProps) {
  if (numbers.length === 0) return null;
  return (
    <span className={styles.prs}>
      {numbers.map((n) => (
        <PrLink key={n} repo={repo} number={n} title={titleOf(n)} />
      ))}
    </span>
  );
}

function DigestDetails({ digest, repo }: { digest: StoredDigest; repo: string }) {
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const toggle = (index: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  const areaLabel = (id: string) => digest.areas.find((a) => a.id === id)?.label ?? id;
  const prTitle = (n: number) => digest.prs.find((p) => p.number === n)?.title ?? "";
  // Keyword matches the model did not confirm are listed by number only, one line per area.
  const confirmed = digest.mine.filter((item) => item.confirmed);
  const unconfirmed = new Map<string, number[]>();
  for (const item of digest.mine) {
    if (!item.confirmed) unconfirmed.set(item.area, [...(unconfirmed.get(item.area) ?? []), item.pr]);
  }

  return (
    <div className={styles.details}>
      <ul className={styles.themes}>
        {digest.themes.map((theme, index) => (
          <li key={theme.title}>
            <button
              type="button"
              className={styles.themeTitle}
              aria-expanded={open.has(index)}
              onClick={() => toggle(index)}
            >
              {open.has(index) ? "▾" : "▸"} {theme.title}
            </button>
            <PrList repo={repo} numbers={theme.keyPrs} titleOf={prTitle} />
            {open.has(index) && (
              <dl className={styles.theme}>
                <dt>Why</dt>
                <dd>{theme.why}</dd>
                {theme.landed && (
                  <>
                    <dt>Landed</dt>
                    <dd>{theme.landed}</dd>
                  </>
                )}
                {theme.inProgress && (
                  <>
                    <dt>In progress</dt>
                    <dd>{theme.inProgress}</dd>
                  </>
                )}
              </dl>
            )}
          </li>
        ))}
      </ul>
      {digest.mine.length > 0 && (
        <>
          <h4 className={styles.subhead}>In your areas</h4>
          <ul className={styles.notes}>
            {confirmed.map((item) => (
              <li key={`${item.area}:${item.pr}`}>
                <PrLink repo={repo} number={item.pr} title={prTitle(item.pr)} />{" "}
                <span className={styles.area}>{areaLabel(item.area)}</span> {item.why || prTitle(item.pr)}
              </li>
            ))}
            {[...unconfirmed].map(([area, prs]) => (
              <li key={`${area}:matches`}>
                <span className={styles.area}>
                  {confirmed.some((item) => item.area === area) ? "Also matching" : "Matching"} {areaLabel(area)}:
                </span>
                <PrList repo={repo} numbers={prs} titleOf={prTitle} />
              </li>
            ))}
          </ul>
        </>
      )}
      {digest.notable.length > 0 && (
        <>
          <h4 className={styles.subhead}>Worth a look</h4>
          <ul className={styles.notes}>
            {digest.notable.map((note) => (
              <li key={note.pr}>
                <PrLink repo={repo} number={note.pr} title={prTitle(note.pr)} /> {note.why}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

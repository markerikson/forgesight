import { useEffect, useRef, useState } from "react";
import type { ViewEvent } from "../../core/index.ts";
import { firstLine } from "../../core/pipeline/text.ts";
import { describeEvent, eventUrl, refText } from "../events.ts";
import { relativeTime } from "../format.ts";
import { NEW_COMMENT_ATTR } from "../jump.ts";
import { Avatar } from "./Avatar.tsx";
import { Markdown } from "./Markdown.tsx";
import { SubjectLink } from "./SubjectLink.tsx";
import styles from "./EventItem.module.css";

/** An old comment folded to one line, which a click opens. */
export interface Fold {
  expanded: boolean;
  onToggle: () => void;
  /** Replies that open with a folded discussion thread. */
  replyCount?: number;
}

interface Props {
  event: ViewEvent;
  now: number | null;
  /** Show the markdown body; collapsed-group items render as one line. */
  withBody: boolean;
  /** The comment is a discussion's chosen answer. */
  answer?: boolean;
  /** Folds the comment to a header line showing the start of its body. */
  fold?: Fold;
  /** Cuts a long body to a few lines until "Show more" is clicked. */
  clamp?: boolean;
  /** An old comment edited since the last visit. */
  edited?: boolean;
}

/** The event description, with any referenced PR or issue as a link into the app. */
function EventText({ event }: { event: ViewEvent }) {
  const text = describeEvent(event);
  const ref = event.data.ref;
  const label = ref ? refText(ref) : "";
  const at = label ? text.lastIndexOf(label) : -1;
  if (!ref || at === -1) return text;
  const url = `https://github.com/${ref.repo}/${ref.kind === "pr" ? "pull" : "issues"}/${ref.number}`;
  return (
    <>
      {text.slice(0, at)}
      <SubjectLink subjectKey={`${ref.repo}#${ref.number}`} url={url}>
        {label}
      </SubjectLink>
      {text.slice(at + label.length)}
    </>
  );
}

function ClampedBody({ source }: { source: string }) {
  const [full, setFull] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const content = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = content.current;
    if (!el) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of el.children) observer.observe(child);
    return () => observer.disconnect();
  }, [source]);

  return (
    <>
      <div ref={content} className={full ? undefined : `${styles.clamp} ${overflows ? styles.faded : ""}`}>
        <Markdown source={source} />
      </div>
      {(overflows || full) && (
        <button type="button" className={styles.showMore} onClick={() => setFull((value) => !value)}>
          {full ? "Show less" : "Show more"}
        </button>
      )}
    </>
  );
}

export function EventItem({ event, now, withBody, answer = false, fold, clamp = false, edited = false }: Props) {
  const url = eventUrl(event);
  const text = event.body ?? event.data.firstComment?.body;
  const folded = fold !== undefined && !fold.expanded;
  const body = withBody && !folded ? text : undefined;
  const classes = [
    styles.event,
    event.isNew && styles.new,
    event.data.replyTo && styles.reply,
    answer && styles.answer,
    folded && styles.folded,
  ];
  const marker = event.isNew && body ? { [NEW_COMMENT_ATTR]: "" } : {};
  return (
    <div className={classes.filter(Boolean).join(" ")} {...marker}>
      <div className={styles.line}>
        {fold && (
          <button type="button" className={styles.chevron} aria-expanded={fold.expanded} onClick={fold.onToggle}>
            <span aria-hidden="true">{fold.expanded ? "▾" : "▸"}</span>
          </button>
        )}
        {event.actor && <Avatar login={event.actor.login} isBot={event.actor.isBot} />}
        <span className={styles.actor}>
          {event.actor?.login ?? (event.kind === "baseChanged" ? "GitHub" : "someone")}
          {event.actor?.isBot && <span className={styles.bot}>bot</span>}
          {answer && <span className={styles.answerTag}>answer</span>}
          {edited && (
            <span className={styles.editedTag} title={`Edited ${event.data.editedAt ?? ""}`}>
              edited
            </span>
          )}
        </span>
        {folded ? (
          <button type="button" className={`${styles.what} ${styles.snippet}`} onClick={fold.onToggle}>
            <span className={styles.snippetText}>{text ? firstLine(text) : describeEvent(event)}</span>
            {fold.replyCount ? (
              <span className={styles.replyCount}>
                {" "}· {fold.replyCount} {fold.replyCount === 1 ? "reply" : "replies"}
              </span>
            ) : null}
          </button>
        ) : (
          <span className={styles.what}>
            <EventText event={event} />
          </span>
        )}
        {now !== null && (
          <time className={styles.time} dateTime={event.at} title={event.at}>
            {url ? (
              <a href={url} target="_blank" rel="noopener noreferrer">
                {relativeTime(event.at, now)}
              </a>
            ) : (
              relativeTime(event.at, now)
            )}
          </time>
        )}
      </div>
      {body && <div className={styles.body}>{clamp ? <ClampedBody source={body} /> : <Markdown source={body} />}</div>}
    </div>
  );
}

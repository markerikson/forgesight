import { Fragment, type ReactNode, useMemo } from "react";
import type { Round, RoundEntry, SubjectKind } from "../../core/index.ts";
import {
  canFocus,
  editedSinceVisit,
  entryId,
  type FocusItem,
  focusEntries,
  hasBody,
  lastVisitIndex,
  newCommentCount,
} from "../focus.ts";
import { relativeTime } from "../format.ts";
import { jumpToNewComment } from "../jump.ts";
import { useAppDispatch, useAppSelector } from "../store/hooks.ts";
import { commentId, focusNewSet, foldId, groupsToggled } from "../store/view.ts";
import { CollapsedGroup } from "./CollapsedGroup.tsx";
import { EventItem } from "./EventItem.tsx";
import styles from "./RoundView.module.css";

interface Props {
  subjectKey: string;
  kind: SubjectKind;
  round: Round;
  index: number;
  focused: boolean;
  now: number | null;
  /** `dismissedAt` when the user opened the subject; null on a first visit. */
  lastVisitAt: string | null;
  /** Comment id of a discussion's chosen answer. */
  answerId?: string | null;
  /** Shown before the entries: the oldest round's line about comments not loaded yet. */
  earlier?: ReactNode;
}

export function roundDomId(subjectKey: string, index: number): string {
  return `round-${subjectKey.replace(/[^A-Za-z0-9_-]/g, "_")}-${index}`;
}

interface ItemProps {
  subjectKey: string;
  now: number | null;
  answerId: string | null;
  lastVisitAt: string | null;
}

function Entry({
  entry,
  subjectKey,
  now,
  answerId,
  lastVisitAt,
  clamp = false,
}: ItemProps & { entry: RoundEntry; clamp?: boolean }) {
  if (entry.type === "group") return <CollapsedGroup subjectKey={subjectKey} group={entry.group} now={now} />;
  return (
    <EventItem
      event={entry.event}
      now={now}
      withBody={entry.event.level === "show"}
      answer={answerId !== null && entry.event.id === answerId}
      edited={editedSinceVisit(entry.event, lastVisitAt)}
      clamp={clamp}
    />
  );
}

/** An old entry inside an opened fold: comments as headers, other events as they are. */
function OldEntry({ entry, ...props }: ItemProps & { entry: RoundEntry }) {
  if (hasBody(entry)) return <Header {...props} item={{ kind: "header", event: entry.event, replies: [] }} />;
  return <Entry {...props} entry={entry} />;
}

function Header({
  item,
  subjectKey,
  now,
  answerId,
  lastVisitAt,
}: ItemProps & { item: Extract<FocusItem, { kind: "header" }> }) {
  const dispatch = useAppDispatch();
  const id = commentId(subjectKey, item.event.id);
  const expanded = useAppSelector((state) => state.view.expandedGroups.includes(id));
  const fold = {
    expanded,
    onToggle: () => dispatch(groupsToggled([id])),
    ...(item.replies.length > 0 ? { replyCount: item.replies.length } : {}),
  };
  return (
    <>
      <EventItem
        event={item.event}
        now={now}
        withBody
        answer={answerId !== null && item.event.id === answerId}
        edited={editedSinceVisit(item.event, lastVisitAt)}
        fold={fold}
      />
      {expanded &&
        item.replies.map((reply) => (
          <Entry
            key={entryId(reply)}
            entry={reply}
            subjectKey={subjectKey}
            now={now}
            answerId={answerId}
            lastVisitAt={lastVisitAt}
          />
        ))}
    </>
  );
}

function foldLabel(item: Extract<FocusItem, { kind: "folded" }>): string {
  const noun = item.replies
    ? item.comments === 1
      ? "earlier reply"
      : "earlier replies"
    : item.comments === 1
      ? "earlier comment"
      : "earlier comments";
  const others = item.others > 0 ? ` and ${item.others} other ${item.others === 1 ? "event" : "events"}` : "";
  return `${item.comments} ${noun}${others}`;
}

function Folded({ item, ...props }: ItemProps & { item: Extract<FocusItem, { kind: "folded" }> }) {
  const dispatch = useAppDispatch();
  const id = foldId(props.subjectKey, item.id);
  const expanded = useAppSelector((state) => state.view.expandedGroups.includes(id));
  return (
    <div className={`${styles.fold} ${item.replies ? styles.replyFold : ""}`}>
      <button type="button" className={styles.foldToggle} aria-expanded={expanded} onClick={() => dispatch(groupsToggled([id]))}>
        <span className={styles.chevron} aria-hidden="true">
          {expanded ? "▾" : "▸"}
        </span>
        {foldLabel(item)}
      </button>
      {expanded && item.entries.map((entry) => <OldEntry key={entryId(entry)} entry={entry} {...props} />)}
    </div>
  );
}

function Item({ item, ...props }: ItemProps & { item: FocusItem }) {
  switch (item.kind) {
    case "full":
      return <Entry {...props} entry={item.entry} clamp={item.context} />;
    case "header":
      return <Header {...props} item={item} />;
    case "folded":
      return <Folded {...props} item={item} />;
  }
}

function itemKey(item: FocusItem): string {
  switch (item.kind) {
    case "full":
      return entryId(item.entry);
    case "header":
      return item.event.id;
    case "folded":
      return `fold:${item.id}`;
  }
}

export function RoundView({
  subjectKey,
  kind,
  round,
  index,
  focused,
  now,
  lastVisitAt,
  answerId = null,
  earlier = null,
}: Props) {
  const dispatch = useAppDispatch();
  const focusNew = useAppSelector((state) => state.view.focusNew);
  const label = round.startLabel ?? (round.startedBy ? "New round" : "Earlier");
  const focusable = canFocus(round.entries, lastVisitAt);
  const newCount = newCommentCount(round.entries);
  const items = useMemo<FocusItem[]>(
    () =>
      focusable && focusNew
        ? focusEntries({ kind, entries: round.entries, answerId })
        : round.entries.map((entry) => ({ kind: "full", entry, context: false })),
    [focusable, focusNew, kind, round.entries, answerId],
  );
  const boundary = lastVisitAt === null ? -1 : lastVisitIndex(kind, round.entries);
  const boundaryId = boundary === -1 ? null : entryId(round.entries[boundary]!);
  const props = { subjectKey, now, answerId, lastVisitAt };

  return (
    <section
      id={roundDomId(subjectKey, index)}
      className={`${styles.round} ${focused ? styles.focused : ""}`}
      aria-label={label}
    >
      <header className={styles.header}>
        <span className={styles.label}>{label}</span>
        {round.isNew && <span className={styles.newTag}>new</span>}
        {newCount > 0 && lastVisitAt !== null && (
          <button type="button" className={styles.jump} title="Next new comment (])" onClick={() => jumpToNewComment(1)}>
            {newCount} new · next ↓
          </button>
        )}
        {focusable && (
          <span className={styles.modes} role="group" aria-label="Comments to show">
            <button type="button" aria-pressed={focusNew} title="Fold old comments (c)" onClick={() => dispatch(focusNewSet(true))}>
              New only
            </button>
            <button type="button" aria-pressed={!focusNew} title="Show every comment (c)" onClick={() => dispatch(focusNewSet(false))}>
              All
            </button>
          </span>
        )}
        {round.hiddenCount > 0 && <span className={styles.hidden}>{round.hiddenCount} hidden</span>}
        {now !== null && (
          <time className={styles.time} dateTime={round.startedAt} title={round.startedAt}>
            {relativeTime(round.startedAt, now)}
          </time>
        )}
      </header>
      <div className={styles.entries}>
        {earlier}
        {items.map((item) => {
          const key = itemKey(item);
          return (
            <Fragment key={key}>
              {item.kind === "full" && entryId(item.entry) === boundaryId && (
                <div className={styles.lastVisit} role="separator">
                  <span>
                    Last visit
                    {lastVisitAt && now !== null ? ` · ${relativeTime(lastVisitAt, now)} ago` : ""}
                  </span>
                </div>
              )}
              <Item item={item} {...props} />
            </Fragment>
          );
        })}
        {round.entries.length === 0 && round.pushCount <= 1 && <p className={styles.empty}>No visible activity.</p>}
      </div>
    </section>
  );
}

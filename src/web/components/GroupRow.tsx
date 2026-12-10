import { memo, useState, type KeyboardEvent, type MouseEvent } from "react";
import {
  groupAuthors,
  groupKey,
  groupTotals,
  type InboxGroup,
  isNewIssuesGroup,
  isNewWorkstream,
  type UnlistedMember,
  type UnlistedReason,
} from "../../core/inbox.ts";
import type { WsPriority as WorkstreamPriority } from "../../core/workstream-state.ts";
import { firstLine } from "../../core/pipeline/text.ts";
import {
  doneAllWorkstream,
  groupDoneKeys,
  mergeWorkstreamInto,
  openWorkstreamSnooze,
  renameWorkstream,
  setWorkstreamPriority,
} from "../store/actions.ts";
import { useAppDispatch, useAppSelector } from "../store/hooks.ts";
import { MEMBER_CAP, selectActivityFilter, selectGoneKeys, toggleWorkstream } from "../store/view.ts";
import { relativeTime, repoShortName, stateCountsText } from "../format.ts";
import { Avatar } from "./Avatar.tsx";
import { sumFindingIcons } from "../../core/findings/index.ts";
import { FindingBadges, StateIcon } from "./Badges.tsx";
import { anchorBelow } from "./SnoozeMenu.tsx";
import { SubjectLink } from "./SubjectLink.tsx";
import { rowDomId } from "./ThreadRow.tsx";
import { WorkstreamPicker } from "./WorkstreamPicker.tsx";
import rowStyles from "./ThreadRow.module.css";
import styles from "./GroupRow.module.css";

interface Props {
  group: InboxGroup;
  index: number;
  selected: boolean;
  expanded: boolean;
  now: number | null;
  onSelect: (key: string, index: number) => void;
}

const PRIORITY_LABELS: Record<WorkstreamPriority, string> = { normal: "Normal", low: "Low", muted: "Muted" };

export const GroupRow = memo(function GroupRow({ group, index, selected, expanded, now, onSelect }: Props) {
  const dispatch = useAppDispatch();
  const [editing, setEditing] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [mergeAnchor, setMergeAnchor] = useState<{ top: number; left: number } | null>(null);
  const key = groupKey(group.id);
  const gone = useAppSelector(selectGoneKeys);
  // An active Updates filter trims the group to its matching members, so done covers only them.
  const filtering = useAppSelector(selectActivityFilter).length > 0;
  const doneCount = groupDoneKeys(group, gone, filtering).length;
  const count = group.members.length + (filtering ? 0 : group.moreCount);
  const summaryFirst = group.summary ? firstLine(group.summary.text) : "";
  const summaryMore = group.summary !== null && group.summary.text.trim() !== summaryFirst;
  const authors = groupAuthors(group);
  const totals = groupTotals(group);
  const activityAt = group.sortAt || totals.lastActivityAt;
  const stored = !isNewIssuesGroup(group);

  const act = (e: MouseEvent, fn: () => void) => {
    e.stopPropagation();
    fn();
  };
  const finishRename = (value: string | null) => {
    setEditing(false);
    if (value !== null && value.trim() !== group.name) dispatch(renameWorkstream(group, value));
  };
  const onRenameKey = (e: KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === "Enter") finishRename(e.currentTarget.value);
    else if (e.key === "Escape") finishRename(null);
  };

  return (
    <li
      id={rowDomId(key)}
      role="option"
      aria-selected={selected}
      aria-expanded={expanded}
      className={`${rowStyles.row} ${styles.group} ${selected ? rowStyles.selected : ""} ${group.isNew ? rowStyles.unread : ""}`}
      onClick={() => onSelect(key, index)}
    >
      <div className={rowStyles.line}>
        <button
          type="button"
          className={styles.toggle}
          aria-label={expanded ? "Collapse workstream" : "Expand workstream"}
          title={expanded ? "Collapse (←)" : "Expand (→)"}
          onClick={(e) => act(e, () => dispatch(toggleWorkstream(group.id)))}
        >
          {expanded ? "▾" : "▸"}
        </button>
        <span className={rowStyles.repo}>{repoShortName(group.repo)}</span>
        {editing ? (
          <input
            className={styles.rename}
            defaultValue={group.name}
            aria-label="Workstream name"
            placeholder="Empty resets to the generated name"
            autoFocus
            onClick={(e) => e.stopPropagation()}
            onKeyDown={onRenameKey}
            onBlur={(e) => finishRename(e.currentTarget.value)}
          />
        ) : stored ? (
          <span
            className={rowStyles.title}
            title={`${group.name} (double-click to rename)`}
            onDoubleClick={(e) => act(e, () => setEditing(true))}
          >
            {group.name}
          </span>
        ) : (
          <span className={rowStyles.title}>{group.name}</span>
        )}
        <span
          className={styles.count}
          title={
            filtering
              ? `${count} matching updates`
              : stored
                ? `${count} pull requests and issues`
                : `${count} new issues`
          }
        >
          {count}
        </span>
        {isNewWorkstream(group) && <span className={styles.newBadge}>new workstream</span>}
        {group.summary?.changed && <span className={styles.changed}>summary updated</span>}
        {group.priority !== "normal" && <span className={styles.badge}>{PRIORITY_LABELS[group.priority]}</span>}
        {group.closed && <span className={styles.badge}>closed</span>}
        <FindingBadges icons={sumFindingIcons(group.members.map((m) => m.findings))} />
        {!editing && (
          <div className={rowStyles.actions}>
            {stored && (
              <>
                <select
              className={styles.priority}
              title="Workstream priority"
              value={group.priority}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => dispatch(setWorkstreamPriority(group, e.currentTarget.value as WorkstreamPriority))}
            >
              {(Object.keys(PRIORITY_LABELS) as WorkstreamPriority[]).map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABELS[p]}
                </option>
              ))}
            </select>
            <button
              type="button"
              title="Snooze (s)"
              onClick={(e) => act(e, () => dispatch(openWorkstreamSnooze(group, anchorBelow(e.currentTarget))))}
            >
              Snooze
            </button>
            <button
              type="button"
              title="Merge this workstream into another"
              onClick={(e) => act(e, () => setMergeAnchor(anchorBelow(e.currentTarget)))}
            >
              Merge…
            </button>
              </>
            )}
            {doneCount > 0 && (
              <button
                type="button"
                className={rowStyles.done}
                title={
                  filtering ? "Mark the matching members done (e)" : "Mark every member with a notification done (e)"
                }
                onClick={(e) => act(e, () => dispatch(doneAllWorkstream(group)))}
              >
                Done all ({doneCount})
              </button>
            )}
          </div>
        )}
      </div>
      <div className={`${rowStyles.line} ${rowStyles.sub}`}>
        {authors.top.map((login) => (
          <span key={login} className={styles.author}>
            <Avatar login={login} />
            <span className={rowStyles.author}>{login}</span>
          </span>
        ))}
        {authors.others > 0 && <span className={styles.closed}>+{authors.others}</span>}
        <span className={rowStyles.summary}>{stateCountsText(totals)}</span>
        {group.closedByAuthor > 0 && <span className={styles.closed}>{group.closedByAuthor} closed by author</span>}
        {now !== null && activityAt && (
          <span className={rowStyles.time} title="Latest member activity">
            {relativeTime(activityAt, now)}
          </span>
        )}
      </div>
      {stored && (
      <div className={`${rowStyles.line} ${rowStyles.sub}`}>
        <span className={rowStyles.summary}>
          {group.summary?.status && <span className={styles.status}>{group.summary.status} · </span>}
          {summaryFirst || "No summary yet"}
        </span>
        {summaryMore && (
          <button
            type="button"
            className={styles.more}
            aria-expanded={summaryOpen}
            onClick={(e) => act(e, () => setSummaryOpen((open) => !open))}
          >
            {summaryOpen ? "less" : "more"}
          </button>
        )}
      </div>
      )}
      {summaryOpen && group.summary && <p className={styles.summaryText}>{group.summary.text}</p>}
      {mergeAnchor && (
        <WorkstreamPicker
          repo={group.repo}
          title={`Merge “${group.name}” into…`}
          excludeId={group.id}
          anchor={mergeAnchor}
          onChoose={(id, name) => dispatch(mergeWorkstreamInto(group, id, name))}
          onClose={() => setMergeAnchor(null)}
        />
      )}
    </li>
  );
});

interface FooterProps {
  group: InboxGroup;
  /** Listed members not shown because the expanded list is capped. */
  capped: number;
  /** The user asked to see every member. */
  full: boolean;
  onShowAll: (id: string) => void;
}

export const UNLISTED_LABELS: Record<UnlistedReason, string> = {
  hidden: "muted",
  snoozed: "snoozed",
  noThread: "not subscribed",
};

/**
 * Closes an expanded workstream: the rest of the stack that has no row here (muted, snoozed, or
 * never notified), the cap expander, and a count of members the inbox knows nothing about.
 */
export function GroupFooter({ group, capped, full, onShowAll }: FooterProps) {
  const room = capped > 0 ? 0 : full ? Infinity : Math.max(3, MEMBER_CAP - group.members.length);
  const shown = group.unlisted.slice(0, room);
  const more = capped + group.unlisted.length - shown.length;
  const unknown = Math.max(0, group.moreCount - group.unlisted.length);
  if (shown.length === 0 && more === 0 && unknown === 0) return null;
  return (
    <>
      {shown.map((m) => (
        <UnlistedRow key={m.key} member={m} />
      ))}
      <li role="none" className={styles.footer}>
        {more > 0 && (
          <button type="button" className={styles.more} onClick={() => onShowAll(group.id)}>
            and {more} more
          </button>
        )}
        {unknown > 0 && (
          <span title="Members the inbox has no details for yet">
            {more > 0 ? " · " : ""}
            {unknown} more not listed
          </span>
        )}
      </li>
    </>
  );
}

function UnlistedRow({ member }: { member: UnlistedMember }) {
  const label = member.number === null ? member.title : `#${member.number} ${member.title}`;
  return (
    <li role="none" className={styles.unlisted}>
      <StateIcon kind="pr" state={member.state} draft={member.draft} merged={member.state === "MERGED"} />
      <SubjectLink subjectKey={member.key} url={member.url} className={styles.unlistedTitle} title={label}>
        {label}
      </SubjectLink>
      <span className={styles.why}>{UNLISTED_LABELS[member.why]}</span>
    </li>
  );
}

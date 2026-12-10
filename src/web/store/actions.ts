import type { InboxRow, SubjectKey } from "../../core/index.ts";
import { type InboxEntry, type InboxGroup, isGroup } from "../../core/inbox.ts";
import type { WsPriority } from "../../core/workstream-state.ts";
import { snoozeChoices } from "../ops.ts";
import { applyState, applyWorkstream } from "./state-api.ts";
import {
  moveSelection,
  matchesActivity,
  selectActivityFilter,
  selectGoneKeys,
  selectInbox,
  snoozeMenuClosed,
  snoozeMenuOpened,
  type SnoozeMenuState,
  type ViewThunk,
} from "./view.ts";

export function isMuted(row: InboxRow): boolean {
  return row.reasons.includes("muted");
}

export function markDone(keys: SubjectKey[]): ViewThunk {
  return applyState(keys, { kind: "done" });
}

export function toggleMute(row: InboxRow): ViewThunk {
  return applyState([row.key], { kind: isMuted(row) ? "unmute" : "mute" });
}

export function muteAndUnsubscribe(row: InboxRow): ViewThunk {
  return applyState([row.key], { kind: "unsubscribe" });
}

export function toggleUnread(row: InboxRow): ViewThunk {
  return applyState([row.key], { kind: row.unread ? "read" : "unread" });
}

export function openSnoozeMenu(rows: InboxRow[], anchor: SnoozeMenuState["anchor"] = null): ViewThunk {
  return (dispatch) => {
    if (rows.length === 0) return;
    dispatch(
      snoozeMenuOpened({
        keys: rows.map((row) => row.key),
        draft: rows.every((row) => row.draft),
        snoozed: rows.every((row) => row.section === "snoozed"),
        anchor,
      }),
    );
  };
}

export function menuChoices(menu: SnoozeMenuState, now: Date) {
  return snoozeChoices(now, { draft: menu.draft, snoozed: menu.snoozed });
}

/** Applies the snooze menu choice at `index`, or the highlighted one when omitted. */
export function chooseSnooze(index?: number): ViewThunk {
  return (dispatch, getState) => {
    const menu = getState().view.snoozeMenu;
    if (!menu) return;
    const choice = menuChoices(menu, new Date())[index ?? menu.index];
    if (!choice) return;
    dispatch(snoozeMenuClosed());
    const { op } = choice;
    if (menu.workstream !== undefined && (op.kind === "snooze" || op.kind === "unsnooze")) {
      dispatch(applyWorkstream(menu.workstream, op));
    } else {
      dispatch(applyState(menu.keys, op));
    }
  };
}

/** "Done all" asks for confirmation above this many rows. */
export const CONFIRM_DONE_ALL = 20;

/** True when `count` items may be marked done: small batches go through, larger ones ask first. */
export function confirmDoneAll(count: number): boolean {
  return count <= CONFIRM_DONE_ALL || window.confirm(`Mark all ${count} items done?`);
}

/**
 * Subject keys "Done all" acts on: loose rows plus the members each group shows. A group in
 * Hidden contributes only its hidden members: a muted group also lists live Waiting or Updates
 * rows, which a Hidden "Done all" leaves alone. Keys in `gone` (dimmed rows that already left the
 * live list) are skipped too.
 */
export function doneKeys(
  entries: readonly InboxEntry[],
  gone: ReadonlySet<string> = new Set(),
): SubjectKey[] {
  const keys = new Set<SubjectKey>();
  for (const entry of entries) {
    if (isGroup(entry)) {
      for (const member of entry.members) {
        if (entry.section !== "hidden" || member.section === "hidden") keys.add(member.key);
      }
    }
    else keys.add(entry.key);
  }
  return [...keys].filter((key) => !gone.has(key));
}

/**
 * Subject keys a group's "Done all" acts on: every member with a notification, listed or not, so
 * the whole workstream leaves GitHub's inbox. With an Updates event-kind filter active, only the
 * matching listed members, since the filter narrows what done may touch. Members with no
 * notification and keys in `gone` (dimmed rows that already left the live list) are skipped too.
 */
export function groupDoneKeys(
  group: InboxGroup,
  gone: ReadonlySet<string> = new Set(),
  filtering = false,
): SubjectKey[] {
  if (filtering) return group.members.map((row) => row.key).filter((key) => !gone.has(key));
  const keys = new Set<SubjectKey>(group.members.map((row) => row.key));
  for (const member of group.unlisted) if (member.why !== "noThread") keys.add(member.key);
  return [...keys].filter((key) => !gone.has(key));
}

/** Marks a workstream's members done, one per-subject done op for the batch. An Updates
 * event-kind filter narrows it to the matching members; with no filter the whole group leaves. */
export function doneAllWorkstream(group: InboxGroup): ViewThunk {
  return (dispatch, getState) => {
    const state = getState();
    const filter = selectActivityFilter(state);
    const trimmed =
      filter.length > 0 ? { ...group, members: group.members.filter((row) => matchesActivity(row, filter)) } : group;
    const keys = groupDoneKeys(trimmed, selectGoneKeys(state), filter.length > 0);
    if (keys.length === 0 || !confirmDoneAll(keys.length)) return;
    dispatch(markDone(keys));
  };
}

export function setWorkstreamPriority(group: InboxGroup, priority: WsPriority): ViewThunk {
  return applyWorkstream(group.id, { kind: "setPriority", priority });
}

export function toggleWorkstreamMute(group: InboxGroup): ViewThunk {
  return setWorkstreamPriority(group, group.priority === "muted" ? "normal" : "muted");
}

/** Renames the group; an empty name goes back to the generated name. */
export function renameWorkstream(group: InboxGroup, name: string): ViewThunk {
  const trimmed = name.trim();
  return applyWorkstream(group.id, { kind: "rename", name: trimmed === "" ? null : trimmed });
}

/** Merges the group into workstream `targetId`; the target keeps its ID and name. */
export function mergeWorkstreamInto(group: InboxGroup, targetId: string, targetName: string): ViewThunk {
  return applyWorkstream(targetId, { kind: "merge", from: group.id }, targetName);
}

export function removeFromWorkstream(group: InboxGroup, key: SubjectKey): ViewThunk {
  return applyWorkstream(group.id, { kind: "remove", key });
}

/** Adds a PR that is in no workstream to workstream `id`. */
export function addToWorkstream(key: SubjectKey, id: string, name: string): ViewThunk {
  return applyWorkstream(id, { kind: "add", key }, name);
}

/**
 * Records that the group was opened, clearing "new workstream" and "summary changed". Reads the
 * group's current entry: one that an op already moved out of the list, or that a priority change
 * already marked seen, is left alone. The server lets an earlier op on the group be undone past
 * this seen op.
 */
export function markWorkstreamSeen(id: string): ViewThunk {
  return (dispatch, getState) => {
    const group = selectInbox(getState())?.rows.find((entry) => isGroup(entry) && entry.id === id);
    if (!group || !isGroup(group) || (!group.isNew && !group.summary?.changed)) return;
    dispatch(applyWorkstream(group.id, { kind: "seen", summaryHash: group.summary?.hash ?? null }));
  };
}

export function openWorkstreamSnooze(group: InboxGroup, anchor: SnoozeMenuState["anchor"] = null): ViewThunk {
  return (dispatch) => {
    dispatch(
      snoozeMenuOpened({
        keys: [],
        workstream: group.id,
        draft: group.members.length > 0 && group.members.every((row) => row.draft),
        snoozed: group.snoozed,
        anchor,
      }),
    );
  };
}

export function nextRow(): ViewThunk {
  return moveSelection(1);
}

import { createSelector, createSlice, type PayloadAction, type ThunkAction, type UnknownAction } from "@reduxjs/toolkit";
import type { ActivityKind, InboxPayload, InboxRow, Section } from "../../core/index.ts";
import { api, POLL_MS } from "./api.ts";
import {
  compareRows,
  entryKey,
  groupKey,
  type InboxEntry,
  type InboxGroup,
  isGroup,
  listedSection,
} from "../../core/inbox.ts";
import { asNavigation } from "./history.ts";

export interface ViewState {
  section: Section;
  /** Repo filter within the section; null shows every repo. */
  repo: string | null;
  selectedKey: string | null;
  /** Index of the selected row in the visible list, kept so the selection can fall back to a neighbor. */
  selectedIndex: number;
  /** Ids of collapsed groups the user expanded (see `groupId`). */
  expandedGroups: string[];
  /** Ids of workstream groups expanded in the list. */
  expandedWorkstreams: string[];
  /** Expanded workstreams showing every listed member instead of the first `MEMBER_CAP`. */
  fullWorkstreams: string[];
  helpOpen: boolean;
  /**
   * "New only" mode: old comments fold to one-line headers when a thread has new ones. Saved in
   * localStorage by `useFocusNewSetting`.
   */
  focusNew: boolean;
  /** Focused round in the preview, 0 = newest. */
  roundIndex: number;
  /**
   * Rows read in this list, as they looked when read. They stay listed (dimmed) after a refetch drops
   * them, until the section or repo filter changes.
   */
  lingering: InboxRow[];
  /**
   * Workstreams opened in this list, as they looked when opened. One that leaves the list (its last
   * listed member was read, or it was marked seen) stays listed, like read rows, so Back can return
   * to it.
   */
  lingeringGroups: InboxGroup[];
  /** Undoable changes, newest first. */
  undo: UndoEntry[];
  toast: Toast | null;
  /** Increments on every toast so a timer only dismisses the toast it was started for. */
  toastSeq: number;
  snoozeMenu: SnoozeMenuState | null;
  /** Live-update stream state; queries poll while it is not open. */
  connection: Connection;
  /**
   * Updates event-kind filter, empty for everything. Set only while Updates is open; switching
   * sections clears it.
   */
  activityFilter: ActivityKind[];
}

export interface UndoEntry {
  opId: number;
  label: string;
  keys: string[];
  /** Set when the change was to a workstream rather than to subjects. */
  workstream?: string;
  at: string;
  /** Read rows the change took out of the list; undo puts them back. */
  lingering?: InboxRow[];
}

export interface Toast {
  id: number;
  message: string;
  kind: "info" | "error";
  /** Set when the toast offers Undo. */
  opId?: number;
}

export interface SnoozeMenuState {
  keys: string[];
  /** Set when the menu snoozes a workstream; `keys` is then empty. */
  workstream?: string;
  /** Highlighted choice. */
  index: number;
  draft: boolean;
  snoozed: boolean;
  /** Viewport position of the button that opened it; null centers the menu. */
  anchor: { top: number; left: number } | null;
}

export type Connection = "open" | "connecting" | "closed";

export const UNDO_LIMIT = 20;
/** Members an expanded workstream lists before its "and N more" expander. */
export const MEMBER_CAP = 8;

export const initialViewState: ViewState = {
  section: "waiting",
  repo: null,
  selectedKey: null,
  selectedIndex: 0,
  expandedGroups: [],
  expandedWorkstreams: [],
  fullWorkstreams: [],
  helpOpen: false,
  focusNew: true,
  roundIndex: 0,
  lingering: [],
  lingeringGroups: [],
  undo: [],
  toast: null,
  toastSeq: 0,
  snoozeMenu: null,
  connection: "closed",
  activityFilter: [],
};

export interface UrlState {
  section?: Section;
  repo?: string | null;
  selectedKey?: string | null;
}

export const viewSlice = createSlice({
  name: "view",
  initialState: initialViewState,
  reducers: {
    /** Switching sections (or reselecting the current one) also clears the repo filter. */
    sectionSelected(state, action: PayloadAction<Section>) {
      if (state.section === action.payload && state.repo === null && state.activityFilter.length === 0) return;
      state.section = action.payload;
      state.repo = null;
      state.activityFilter = [];
      state.selectedKey = null;
      state.selectedIndex = 0;
      state.roundIndex = 0;
      state.lingering = [];
      state.lingeringGroups = [];
      state.snoozeMenu = null;
    },
    repoSelected(state, action: PayloadAction<string | null>) {
      state.repo = action.payload;
      state.selectedKey = null;
      state.selectedIndex = 0;
      state.roundIndex = 0;
      state.lingering = [];
      state.lingeringGroups = [];
      state.snoozeMenu = null;
    },
    /** `row` is the row as it looks once read. */
    rowRead(state, action: PayloadAction<InboxRow>) {
      state.lingering = [...state.lingering.filter((r) => r.key !== action.payload.key), action.payload];
    },
    /** A change other than reading took these rows out, and any opened workstream holding them. */
    lingeringDropped(state, action: PayloadAction<string[]>) {
      const keys = new Set(action.payload);
      if (state.lingering.some((r) => keys.has(r.key))) state.lingering = state.lingering.filter((r) => !keys.has(r.key));
      if (state.lingeringGroups.some((g) => g.memberKeys.some((key) => keys.has(key)))) {
        state.lingeringGroups = state.lingeringGroups.filter((g) => !g.memberKeys.some((key) => keys.has(key)));
      }
    },
    groupOpened(state, action: PayloadAction<InboxGroup>) {
      state.lingeringGroups = [...state.lingeringGroups.filter((g) => g.id !== action.payload.id), action.payload];
    },
    lingeringGroupsDropped(state, action: PayloadAction<string[]>) {
      const ids = new Set(action.payload);
      if (state.lingeringGroups.some((g) => ids.has(g.id))) {
        state.lingeringGroups = state.lingeringGroups.filter((g) => !ids.has(g.id));
      }
    },
    undoPushed(state, action: PayloadAction<UndoEntry>) {
      state.undo = [action.payload, ...state.undo].slice(0, UNDO_LIMIT);
    },
    undoRemoved(state, action: PayloadAction<number>) {
      state.undo = state.undo.filter((entry) => entry.opId !== action.payload);
      if (state.toast?.opId === action.payload) state.toast = null;
    },
    toastShown: {
      reducer(state, action: PayloadAction<Omit<Toast, "id">>) {
        state.toastSeq += 1;
        state.toast = { ...action.payload, id: state.toastSeq };
      },
      prepare(message: string, opts: { kind?: Toast["kind"]; opId?: number } = {}) {
        const toast: Omit<Toast, "id"> = { message, kind: opts.kind ?? "info" };
        if (opts.opId !== undefined) toast.opId = opts.opId;
        return { payload: toast };
      },
    },
    /** Dismisses toast `id`, or whatever toast is showing when omitted. */
    toastDismissed(state, action: PayloadAction<number | undefined>) {
      if (action.payload === undefined || state.toast?.id === action.payload) state.toast = null;
    },
    snoozeMenuOpened(state, action: PayloadAction<Omit<SnoozeMenuState, "index">>) {
      state.snoozeMenu = { ...action.payload, index: 0 };
      state.helpOpen = false;
    },
    /** Moves the highlight, wrapping within `count` choices. */
    snoozeMenuMoved(state, action: PayloadAction<{ delta: number; count: number }>) {
      const menu = state.snoozeMenu;
      if (!menu || action.payload.count <= 0) return;
      const { delta, count } = action.payload;
      menu.index = (((menu.index + delta) % count) + count) % count;
    },
    snoozeMenuClosed(state) {
      state.snoozeMenu = null;
    },
    connectionChanged(state, action: PayloadAction<Connection>) {
      state.connection = action.payload;
    },
    /** Adds a kind to the Updates event-kind filter, or drops one already there. */
    activityKindToggled(state, action: PayloadAction<ActivityKind>) {
      state.activityFilter = state.activityFilter.includes(action.payload)
        ? state.activityFilter.filter((kind) => kind !== action.payload)
        : [...state.activityFilter, action.payload];
    },
    rowSelected(state, action: PayloadAction<{ key: string; index: number }>) {
      if (state.selectedKey !== action.payload.key) state.roundIndex = 0;
      state.selectedKey = action.payload.key;
      state.selectedIndex = action.payload.index;
    },
    roundFocused(state, action: PayloadAction<number>) {
      state.roundIndex = Math.max(0, action.payload);
    },
    groupsToggled(state, action: PayloadAction<string[]>) {
      const ids = action.payload;
      const expanded = new Set(state.expandedGroups);
      const expand = ids.some((id) => !expanded.has(id));
      for (const id of ids) {
        if (expand) expanded.add(id);
        else expanded.delete(id);
      }
      state.expandedGroups = [...expanded];
    },
    /** Expands or collapses workstream `id`; `expand` omitted toggles. */
    workstreamToggled(state, action: PayloadAction<{ id: string; expand?: boolean }>) {
      const { id } = action.payload;
      const open = state.expandedWorkstreams.includes(id);
      const expand = action.payload.expand ?? !open;
      if (expand === open) return;
      if (expand) state.expandedWorkstreams.push(id);
      else {
        state.expandedWorkstreams = state.expandedWorkstreams.filter((w) => w !== id);
        state.fullWorkstreams = state.fullWorkstreams.filter((w) => w !== id);
      }
    },
    workstreamShowAll(state, action: PayloadAction<string>) {
      if (!state.fullWorkstreams.includes(action.payload)) state.fullWorkstreams.push(action.payload);
    },
    helpToggled(state) {
      state.helpOpen = !state.helpOpen;
    },
    helpClosed(state) {
      state.helpOpen = false;
    },
    focusNewSet(state, action: PayloadAction<boolean>) {
      state.focusNew = action.payload;
    },
    focusNewToggled(state) {
      state.focusNew = !state.focusNew;
    },
    urlStateRestored(state, action: PayloadAction<UrlState>) {
      const { section, repo, selectedKey } = action.payload;
      if (section !== undefined) state.section = section;
      if (repo !== undefined) state.repo = repo;
      if (selectedKey !== undefined) state.selectedKey = selectedKey;
    },
    /** Back or Forward moved to a history entry; state the URL leaves out goes back to its default. */
    historyRestored(state, action: PayloadAction<UrlState>) {
      const section = action.payload.section ?? initialViewState.section;
      const repo = action.payload.repo ?? null;
      const selectedKey = action.payload.selectedKey ?? null;
      if (section !== state.section || repo !== state.repo) {
        state.section = section;
        state.repo = repo;
        state.activityFilter = [];
        state.selectedIndex = 0;
        state.lingering = [];
        state.lingeringGroups = [];
      }
      if (selectedKey !== state.selectedKey) state.roundIndex = 0;
      state.selectedKey = selectedKey;
      state.snoozeMenu = null;
    },
  },
});

export const {
  sectionSelected,
  repoSelected,
  rowSelected,
  roundFocused,
  groupsToggled,
  workstreamToggled,
  workstreamShowAll,
  helpToggled,
  helpClosed,
  focusNewSet,
  focusNewToggled,
  urlStateRestored,
  historyRestored,
  rowRead,
  lingeringDropped,
  groupOpened,
  lingeringGroupsDropped,
  undoPushed,
  undoRemoved,
  toastShown,
  toastDismissed,
  snoozeMenuOpened,
  snoozeMenuMoved,
  snoozeMenuClosed,
  connectionChanged,
  activityKindToggled,
} = viewSlice.actions;

/** Collapsed groups have no id of their own; the first item's timeline id is stable across refetches. */
export function groupId(subjectKey: string, firstItemId: string): string {
  return `${subjectKey}:${firstItemId}`;
}

/** Expanded-state id of an old comment folded to a header in "new only" mode. */
export function commentId(subjectKey: string, eventId: string): string {
  return groupId(subjectKey, `comment:${eventId}`);
}

/** Expanded-state id of a run of old entries folded to one line in "new only" mode. */
export function foldId(subjectKey: string, firstEntryId: string): string {
  return groupId(subjectKey, `fold:${firstEntryId}`);
}

export function filterRows<E extends InboxEntry>(rows: readonly E[], section: Section, repo: string | null): E[] {
  return rows.filter((row) => row.section === section && (repo === null || row.repo === repo));
}

/** True when a row's new activity matches the Updates event-kind filter; an empty filter matches all. */
export function matchesActivity(row: InboxRow, filter: readonly ActivityKind[]): boolean {
  if (filter.length === 0) return true;
  // Rows derived before the filter existed carry no kinds; "other" keeps them from vanishing.
  const kinds = row.activityKinds ?? ["other"];
  return filter.some((kind) => kinds.includes(kind));
}

/**
 * Keeps the entries whose rows match the Updates event-kind filter, trimming each group to its
 * matching members and dropping groups with none. An empty filter returns the list unchanged.
 */
export function filterByActivity(entries: readonly InboxEntry[], filter: readonly ActivityKind[]): InboxEntry[] {
  if (filter.length === 0) return entries as InboxEntry[];
  const out: InboxEntry[] = [];
  for (const entry of entries) {
    if (isGroup(entry)) {
      const members = entry.members.filter((member) => matchesActivity(member, filter));
      if (members.length > 0) out.push(members.length === entry.members.length ? entry : { ...entry, members });
    } else if (matchesActivity(entry, filter)) {
      out.push(entry);
    }
  }
  return out;
}

const ACTIVITY_KINDS: readonly ActivityKind[] = ["merged", "closed", "ci", "comments", "pushes", "other"];

/** How many rows (loose or inside groups) carry each kind of new activity. */
export function activityCounts(entries: readonly InboxEntry[]): Record<ActivityKind, number> {
  const counts = Object.fromEntries(ACTIVITY_KINDS.map((kind) => [kind, 0])) as Record<ActivityKind, number>;
  for (const entry of entries) {
    for (const row of isGroup(entry) ? entry.members : [entry]) {
      for (const kind of row.activityKinds ?? ["other"]) counts[kind] += 1;
    }
  }
  return counts;
}

/**
 * The selected entry, or its nearest neighbor when it left the list. Nothing is selected until
 * the user picks a row, so opening a section or repo does not mark its first row read.
 */
export function resolveSelection(
  visible: readonly InboxEntry[],
  key: string | null,
  index: number,
): InboxEntry | null {
  if (visible.length === 0 || key === null) return null;
  const found = visible.find((entry) => entryKey(entry) === key);
  if (found) return found;
  // A member of a collapsed workstream (say, restored from the URL) selects its group.
  const owner = visible.find((entry) => isGroup(entry) && entry.members.some((member) => member.key === key));
  if (owner) return owner;
  return visible[Math.min(Math.max(index, 0), visible.length - 1)] ?? null;
}

/** Keys of every subject the entries list, including workstream members. */
export function listedKeys(entries: readonly InboxEntry[]): Set<string> {
  const keys = new Set<string>();
  for (const entry of entries) {
    if (isGroup(entry)) for (const member of entry.members) keys.add(member.key);
    else keys.add(entry.key);
  }
  return keys;
}

/**
 * The navigable list: each entry, and after an expanded workstream its members, up to
 * `MEMBER_CAP` unless the workstream shows all of them.
 */
export function flattenEntries(
  entries: readonly InboxEntry[],
  expanded: readonly string[],
  full: readonly string[],
): InboxEntry[] {
  if (expanded.length === 0) return entries as InboxEntry[];
  const out: InboxEntry[] = [];
  for (const entry of entries) {
    out.push(entry);
    if (!isGroup(entry) || !expanded.includes(entry.id)) continue;
    out.push(...(full.includes(entry.id) ? entry.members : entry.members.slice(0, MEMBER_CAP)));
  }
  return out;
}

export interface RepoCount {
  repo: string;
  count: number;
}

export function repoCounts(payload: InboxPayload | undefined, section: Section): RepoCount[] {
  if (!payload) return [];
  if (section === "waiting" || section === "updates") {
    return payload.sidebar.repos.map((r) => ({ repo: r.repo, count: r[section] })).filter((r) => r.count > 0);
  }
  const counts = new Map<string, number>();
  for (const row of payload.rows) {
    if (row.section === section) counts.set(row.repo, (counts.get(row.repo) ?? 0) + 1);
  }
  return [...counts].map(([repo, count]) => ({ repo, count }));
}

const selectWithHidden = api.endpoints.getInbox.select({ includeHidden: true });
const selectWithoutHidden = api.endpoints.getInbox.select({ includeHidden: false });

export type ViewRootState = Parameters<typeof selectWithHidden>[0] & { view: ViewState };

export const selectView = (state: ViewRootState) => state.view;
export const selectSection = (state: ViewRootState) => state.view.section;
export const selectRepo = (state: ViewRootState) => state.view.repo;

export const selectInbox = (state: ViewRootState): InboxPayload | undefined =>
  (state.view.section === "hidden" ? selectWithHidden(state) : selectWithoutHidden(state)).data;

const emptyRows: InboxEntry[] = [];

/**
 * The section's entries plus read rows the inbox no longer lists, each in its sort position, and
 * opened workstreams of this section that reading their members took out of it.
 */
export function withLingering(
  live: readonly InboxEntry[],
  lingering: readonly InboxRow[],
  section: Section,
  repo: string | null,
  groups: readonly InboxGroup[] = [],
): InboxEntry[] {
  const visible = withLingeringGroups(filterRows(live, section, repo), groups, section, repo);
  if (lingering.length === 0) return visible;
  const liveKeys = listedKeys(live);
  const extra = lingering.filter((row) => !liveKeys.has(row.key) && (repo === null || row.repo === repo));
  if (extra.length === 0) return visible;

  // A read member stays inside its workstream, in stack order, rather than as a loose row. The
  // optimistic patch has already moved it to Hidden, so only loose rows are filtered by section.
  const joined = new Map<string, InboxRow[]>();
  const loose: InboxRow[] = [];
  for (const row of extra) {
    const owner = visible.find((entry) => isGroup(entry) && entry.memberKeys.includes(row.key));
    if (owner) joined.set(entryKey(owner), [...(joined.get(entryKey(owner)) ?? []), row]);
    else if (row.section === section) loose.push(row);
  }
  const entries: InboxEntry[] = [];
  for (const entry of visible) {
    const rows = isGroup(entry) ? joined.get(entryKey(entry)) : undefined;
    if (!isGroup(entry) || !rows) {
      entries.push(entry);
      continue;
    }
    const order = (row: InboxRow) => entry.memberKeys.indexOf(row.key);
    const keys = new Set(rows.map((row) => row.key));
    const members = [...entry.members.filter((m) => !keys.has(m.key)), ...rows].sort((a, b) => order(a) - order(b));
    entries.push({
      ...entry,
      members,
      unlisted: entry.unlisted.filter((member) => !keys.has(member.key)),
      moreCount: Math.max(0, entry.moreCount - rows.length),
    });
  }
  return loose.length === 0 ? entries : [...entries, ...loose].sort(compareRows);
}

/** Puts back opened groups the live list no longer has, without members it lists elsewhere. */
function withLingeringGroups(
  visible: InboxEntry[],
  groups: readonly InboxGroup[],
  section: Section,
  repo: string | null,
): InboxEntry[] {
  if (groups.length === 0) return visible;
  const shown = new Set(visible.map(entryKey));
  const missing = groups.filter(
    (group) => group.section === section && (repo === null || group.repo === repo) && !shown.has(entryKey(group)),
  );
  if (missing.length === 0) return visible;
  const listed = listedKeys(visible);
  const restored = missing.map((group): InboxGroup => {
    const members = group.members.filter((m) => !listed.has(m.key));
    return members.length === group.members.length ? group : Object.assign({}, group, { members });
  });
  return [...visible, ...restored].sort(compareRows);
}

const selectLiveRows = (state: ViewRootState) => selectInbox(state)?.rows ?? emptyRows;
const selectLingering = (state: ViewRootState) => state.view.lingering;
export const selectActivityFilter = (state: ViewRootState) => state.view.activityFilter;

/** Top-level entries of the section, without the Updates event-kind filter applied. */
export const selectAllTopEntries = createSelector(
  [selectLiveRows, selectLingering, selectSection, selectRepo, (state: ViewRootState) => state.view.lingeringGroups],
  withLingering,
);

/** Top-level entries: rows and workstream groups, without expanded members, minus filtered kinds. */
export const selectTopEntries = createSelector([selectAllTopEntries, selectActivityFilter], filterByActivity);

/** The navigable list, with the members of expanded workstreams after their group. */
export const selectVisibleRows = createSelector(
  [
    selectTopEntries,
    (state: ViewRootState) => state.view.expandedWorkstreams,
    (state: ViewRootState) => state.view.fullWorkstreams,
  ],
  flattenEntries,
);

/** Workstream group of each listed member row. */
export const selectGroupOf = createSelector([selectTopEntries], (entries) => {
  const groups = new Map<string, InboxGroup>();
  for (const entry of entries) {
    if (isGroup(entry)) for (const member of entry.members) groups.set(member.key, entry);
  }
  return groups;
});

/** Keys of listed rows the inbox itself no longer has; the list dims them. */
export const selectGoneKeys = createSelector([selectLiveRows, selectLingering], (live, lingering) => {
  const liveKeys = listedKeys(live);
  return new Set(lingering.filter((row) => !liveKeys.has(row.key)).map((row) => row.key));
});

export const selectSelectedEntry = createSelector(
  [selectVisibleRows, (state: ViewRootState) => state.view.selectedKey, (state: ViewRootState) => state.view.selectedIndex],
  resolveSelection,
);

/** The selected subject row; null when nothing or a workstream group is selected. */
export const selectSelectedRow = (state: ViewRootState): InboxRow | null => {
  const entry = selectSelectedEntry(state);
  return entry && !isGroup(entry) ? entry : null;
};

export const selectSelectedGroup = (state: ViewRootState): InboxGroup | null => {
  const entry = selectSelectedEntry(state);
  return entry && isGroup(entry) ? entry : null;
};

export const selectSelectedIndex = createSelector([selectVisibleRows, selectSelectedEntry], (rows, entry) =>
  entry ? rows.indexOf(entry) : -1,
);

export const selectRepoCounts = createSelector([selectInbox, selectSection], repoCounts);

/** Polling stops while the event stream is open; the stream pushes changes instead. */
export const selectPollInterval = (state: ViewRootState) => (state.view.connection === "open" ? 0 : POLL_MS);

export type ViewThunk<R = void> = ThunkAction<R, ViewRootState, unknown, UnknownAction>;

/** Runs `thunk` as a user navigation, so the URL change it makes gets its own Back/Forward entry. */
export function navigate<R>(thunk: ViewThunk<R>): ViewThunk<R> {
  return (dispatch) => asNavigation(() => dispatch(thunk));
}

/** Clicking a list row. */
export function clickRow(key: string, index: number): ViewThunk {
  return navigate((dispatch) => {
    dispatch(rowSelected({ key, index }));
  });
}

export function showSection(section: Section): ViewThunk {
  return navigate((dispatch) => {
    dispatch(sectionSelected(section));
  });
}

export function showRepo(repo: string | null): ViewThunk {
  return navigate((dispatch) => {
    dispatch(repoSelected(repo));
  });
}

/** Restores the view a history entry's URL describes, expanding the selected member's workstream. */
export function restoreHistory(url: UrlState): ViewThunk {
  return (dispatch) => {
    dispatch(historyRestored(url));
    if (url.selectedKey) dispatch(selectSubject(url.selectedKey));
  };
}

export function moveSelection(delta: number): ViewThunk {
  return (dispatch, getState) => {
    const state = getState();
    const rows = selectVisibleRows(state);
    if (rows.length === 0) return;
    const current = selectSelectedIndex(state);
    const index = Math.min(Math.max(current + delta, 0), rows.length - 1);
    const row = rows[index];
    if (row) dispatch(rowSelected({ key: entryKey(row), index }));
  };
}

/**
 * Selects a subject by key, expanding its workstream (and lifting the member cap) when it sits
 * inside one. Returns false when the subject is not in the current list.
 */
export function selectSubject(key: string): ViewThunk<boolean> {
  return (dispatch, getState) => {
    const group = selectGroupOf(getState()).get(key);
    if (group) {
      dispatch(workstreamToggled({ id: group.id, expand: true }));
      dispatch(workstreamShowAll(group.id));
    }
    const index = selectVisibleRows(getState()).findIndex((entry) => entryKey(entry) === key);
    if (index === -1) return false;
    dispatch(rowSelected({ key, index }));
    return true;
  };
}

/**
 * Stores the row shown as selected. When that row is the collapsed workstream of the selected
 * member (a URL or history entry restored before its inbox loaded), expands it to the member
 * instead, so the URL keeps naming the member.
 */
export function settleSelection(): ViewThunk {
  return (dispatch, getState) => {
    const state = getState();
    const entry = selectSelectedEntry(state);
    if (!entry) return;
    const { selectedKey, selectedIndex } = state.view;
    const memberOfGroup =
      selectedKey !== null && isGroup(entry) && entry.members.some((member) => member.key === selectedKey);
    if (memberOfGroup && dispatch(selectSubject(selectedKey))) return;
    const key = entryKey(entry);
    const index = selectSelectedIndex(state);
    if (key !== selectedKey || index !== selectedIndex) dispatch(rowSelected({ key, index }));
  };
}

/** Section that lists subject `key` in either loaded inbox, or null when neither has it. */
export function subjectSection(state: ViewRootState, key: string): Section | null {
  for (const payload of [selectWithoutHidden(state).data, selectWithHidden(state).data]) {
    const section = payload ? listedSection(payload.rows, key) : null;
    if (section !== null) return section;
  }
  return null;
}

/**
 * Opens subject `key` in the app, switching section and clearing the repo filter when needed.
 * Returns false when the inbox does not have it, so the caller's link goes to GitHub instead.
 * This is the one place that decides between the app and GitHub.
 */
export function openSubject(key: string): ViewThunk<boolean> {
  return (dispatch, getState) => {
    if (dispatch(selectSubject(key))) return true;
    const section = subjectSection(getState(), key);
    if (section === null) return false;
    dispatch(sectionSelected(section));
    if (dispatch(selectSubject(key))) return true;
    if (selectInbox(getState()) !== undefined) return false;
    // The section's inbox is still loading; the selection resolves by key once it arrives.
    dispatch(rowSelected({ key, index: 0 }));
    return true;
  };
}

/** Workstream `id` as either loaded inbox lists it, or null when neither has it. */
export function findWorkstream(state: ViewRootState, id: string): InboxGroup | null {
  for (const payload of [selectWithoutHidden(state).data, selectWithHidden(state).data]) {
    for (const entry of payload?.rows ?? []) {
      if (isGroup(entry) && entry.id === id) return entry;
    }
  }
  return null;
}

/**
 * Selects workstream `id`'s row, switching section and clearing the repo filter when needed.
 * Returns false when no loaded inbox lists it.
 */
export function openWorkstream(id: string): ViewThunk<boolean> {
  return (dispatch, getState) => {
    const key = groupKey(id);
    const select = () => {
      const index = selectVisibleRows(getState()).findIndex((entry) => entryKey(entry) === key);
      if (index !== -1) dispatch(rowSelected({ key, index }));
      return index !== -1;
    };
    if (select()) return true;
    const group = findWorkstream(getState(), id);
    if (group === null) return false;
    dispatch(sectionSelected(group.section));
    if (select()) return true;
    if (selectInbox(getState()) !== undefined) return false;
    // The section's inbox is still loading; the selection resolves by key once it arrives.
    dispatch(rowSelected({ key, index: 0 }));
    return true;
  };
}

/**
 * Expands or collapses a workstream (toggles when `expand` is omitted). Collapsing while one of
 * its members is selected moves the selection to the group row.
 */
export function toggleWorkstream(id: string, expand?: boolean): ViewThunk {
  return (dispatch, getState) => {
    const member = selectSelectedRow(getState());
    const memberOfThis = member !== null && selectGroupOf(getState()).get(member.key)?.id === id;
    dispatch(workstreamToggled(expand === undefined ? { id } : { id, expand }));
    if (!memberOfThis || getState().view.expandedWorkstreams.includes(id)) return;
    const key = groupKey(id);
    const index = selectVisibleRows(getState()).findIndex((entry) => entryKey(entry) === key);
    if (index !== -1) dispatch(rowSelected({ key, index }));
  };
}

import { createSlice, type PayloadAction, prepareAutoBatched } from "@reduxjs/toolkit";

export interface SyncState {
  /** The newest change-feed seq this store has data from: server-rendered seeds, events, or mutation responses. */
  seq: number;
}

export const syncSlice = createSlice({
  name: "sync",
  initialState: { seq: 0 } as SyncState,
  reducers: {
    // Auto-batched because seeding dispatches it while a component renders.
    seqSeen: {
      reducer(state, action: PayloadAction<number>) {
        if (action.payload > state.seq) state.seq = action.payload;
      },
      prepare: prepareAutoBatched<number>(),
    },
  },
});

export const { seqSeen } = syncSlice.actions;

export const selectSyncSeq = (state: { sync?: SyncState }) => state.sync?.seq ?? 0;

import { describe, expect, test } from "bun:test";
import { configureStore, createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { renderToReadableStream } from "react-dom/server";
import { Provider, useStore } from "react-redux";
import type { SeedEntry } from "./seed.ts";
import { type ResolvedSeed, createSeedQueries } from "./SeedQueries.tsx";

type Entry = SeedEntry<"get", string, string>;

const cache = createSlice({
  name: "cache",
  initialState: { values: {} as Record<string, string>, writes: 0, version: 0 },
  reducers: {
    written(state, action: PayloadAction<ResolvedSeed<Entry>[]>) {
      for (const e of action.payload) state.values[e.arg] = e.value;
      state.writes += 1;
    },
    versionSeen(state, action: PayloadAction<number>) {
      state.version = Math.max(state.version, action.payload);
    },
  },
});
type State = { cache: ReturnType<typeof cache.reducer> };

const SeedQueries = createSeedQueries<Entry, State>({
  upsert: (entries) => cache.actions.written(entries),
  isStale: (state, entry) => entry.version !== undefined && entry.version < state.cache.version,
  applied: (entries) => cache.actions.versionSeen(Math.max(...entries.map((e) => e.version ?? 0))),
});

function makeStore() {
  return configureStore({ reducer: { cache: cache.reducer } });
}

function Show({ arg }: { arg: string }) {
  const state = useStore<State>().getState();
  return <p>{state.cache.values[arg] ?? "missing"}</p>;
}

async function render(store: ReturnType<typeof makeStore>, entries: Entry[], arg = "a") {
  const stream = await renderToReadableStream(
    <Provider store={store}>
      <SeedQueries entries={entries}>
        <Show arg={arg} />
      </SeedQueries>
    </Provider>,
  );
  await stream.allReady;
  return new Response(stream).text();
}

const entry = (arg: string, value: string | undefined, version?: number): Entry => ({
  endpointName: "get",
  arg,
  value: new Promise((resolve) => setTimeout(() => resolve(value), 1)),
  version,
});

describe("SeedQueries", () => {
  test("writes resolved seeds before its children render", async () => {
    const store = makeStore();
    expect(await render(store, [entry("a", "one", 3)])).toContain("one");
    expect(store.getState().cache).toEqual({ values: { a: "one" }, writes: 1, version: 3 });
  });

  test("writes each promise once per store", async () => {
    const store = makeStore();
    const entries = [entry("a", "one", 3)];
    await render(store, entries);
    await render(store, entries);
    expect(store.getState().cache.writes).toBe(1);

    const other = makeStore();
    await render(other, entries);
    expect(other.getState().cache.writes).toBe(1);
  });

  test("skips a seed older than what the store has seen", async () => {
    const store = makeStore();
    await render(store, [entry("a", "new", 5)]);
    expect(await render(store, [entry("a", "old", 4)])).toContain("new");
    expect(store.getState().cache.writes).toBe(1);
  });

  test("a seed that resolves to undefined writes nothing", async () => {
    const store = makeStore();
    expect(await render(store, [entry("a", undefined, 2)])).toContain("missing");
    expect(store.getState().cache.writes).toBe(0);
  });
});

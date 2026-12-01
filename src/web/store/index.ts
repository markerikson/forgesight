import { configureStore } from "@reduxjs/toolkit";
import { api } from "./api.ts";
import { syncSlice } from "./sync.ts";
import { viewSlice } from "./view.ts";

/** One store per browser tab. Server components fill its query cache through `<SeedQueries>`. */
export function makeStore() {
  return configureStore({
    reducer: {
      [api.reducerPath]: api.reducer,
      [viewSlice.reducerPath]: viewSlice.reducer,
      [syncSlice.reducerPath]: syncSlice.reducer,
    },
    middleware: (gDM) => gDM().concat(api.middleware),
  });
}

export type AppStore = ReturnType<typeof makeStore>;
export type RootState = ReturnType<AppStore["getState"]>;
export type AppDispatch = AppStore["dispatch"];

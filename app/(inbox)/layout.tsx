import type { LayoutOptions } from "@timber-js/app/server";
import type { ReactNode } from "react";
import { documentSeeds } from "#src/server/shell.ts";
import { SeedQueries, StoreProvider } from "#src/web/store/StoreProvider.tsx";

// Renders once per document (and on `router.refresh()`), so the store it holds survives client navigation.
// It reads no params, search params, cookies or headers.
export const layoutOptions = {
  lifetime: "document",
  key: { segmentParams: [] },
} satisfies LayoutOptions;

export default async function InboxLayout({ children }: { children: ReactNode }) {
  const seeds = await documentSeeds();
  return (
    <StoreProvider>
      <SeedQueries entries={seeds}>{children}</SeedQueries>
    </StoreProvider>
  );
}

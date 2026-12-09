import { createApi, fetchBaseQuery } from "@reduxjs/toolkit/query/react";
import { type InboxPayload, isGroup, type SubjectDetail } from "../../core/index.ts";
import type { DigestResponse } from "../../server/handlers/digests.ts";
import type { StatusPayload } from "../../server/handlers/status.ts";
import type { WorkstreamsResponse } from "../../server/handlers/workstreams.ts";
import { subjectPath } from "../paths.ts";
import type { InboxArg } from "./inbox-arg.ts";

export const api = createApi({
  baseQuery: fetchBaseQuery({ baseUrl: "/api" }),
  tagTypes: ["Inbox", "Subject", "Status", "Workstream", "Digest"],
  refetchOnFocus: true,
  endpoints: (build) => ({
    getInbox: build.query<InboxPayload, InboxArg>({
      query: ({ includeHidden }) => `inbox?includeHidden=${includeHidden ? 1 : 0}`,
      providesTags: (result) => {
        const tags: { type: "Inbox" | "Subject" | "Workstream"; id: string }[] = [{ type: "Inbox", id: "LIST" }];
        for (const entry of result?.rows ?? []) {
          if (!isGroup(entry)) {
            tags.push({ type: "Subject", id: entry.key });
            continue;
          }
          tags.push({ type: "Workstream", id: entry.id });
          for (const m of entry.members) tags.push({ type: "Subject", id: m.key });
        }
        return tags;
      },
    }),
    getSubject: build.query<SubjectDetail, string>({
      query: (key) => `subjects/${subjectPath(key)}`,
      providesTags: (result, _error, key) => [
        { type: "Subject", id: key },
        ...(result?.workstream ? [{ type: "Workstream" as const, id: result.workstream.id }] : []),
      ],
    }),
    getStatus: build.query<StatusPayload, void>({
      query: () => "status",
      providesTags: ["Status"],
    }),
    /** The stored workstreams of one repo (`owner/name`), for the merge and add pickers. */
    getWorkstreams: build.query<WorkstreamsResponse, string>({
      query: (repo) => `workstreams?repo=${encodeURIComponent(repo)}`,
      providesTags: (result) => [
        { type: "Workstream", id: "LIST" },
        ...(result?.workstreams ?? []).map((ws) => ({ type: "Workstream" as const, id: ws.id })),
      ],
    }),
    /** A repo digest; with `ifNeeded`, the server queues a new one when the stored one is out of date. */
    getDigest: build.query<DigestResponse, DigestArg>({
      query: ({ scope, since, ifNeeded }) => `digests?${digestParams(scope, since)}${ifNeeded ? "&ifNeeded=1" : ""}`,
      providesTags: (_result, _error, { scope }) => [{ type: "Digest", id: scope }],
    }),
    refreshDigest: build.mutation<DigestResponse, Omit<DigestArg, "ifNeeded">>({
      query: ({ scope, since }) => ({ url: `digests?${digestParams(scope, since)}`, method: "POST" }),
      invalidatesTags: (_result, _error, { scope }) => [{ type: "Digest", id: scope }],
    }),
  }),
});

export interface DigestArg {
  scope: string;
  since: string | null;
  ifNeeded: boolean;
}

function digestParams(scope: string, since: string | null): string {
  const params = new URLSearchParams({ scope });
  if (since) params.set("since", since);
  return params.toString();
}

export const {
  useGetInboxQuery,
  useGetSubjectQuery,
  useGetStatusQuery,
  useGetWorkstreamsQuery,
  useGetDigestQuery,
  useRefreshDigestMutation,
  usePrefetch,
} = api;

/** While the event stream is down, the inbox and status poll on this interval. */
export const POLL_MS = 60_000;

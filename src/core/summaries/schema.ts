/** Structured output for a workstream summary. */
export interface WorkstreamSummaryOutput {
  /** Short name suggestion, a few words. A manual rename wins over it. */
  name: string;
  /** Two or three sentences: what the work does, why, and its scope. */
  summary: string;
  /** One line, only when the workstream is closed or looks tabled. */
  status?: string;
}

export const WORKSTREAM_SUMMARY_SCHEMA = "workstream_summary";
export const REPO_DIGEST_SCHEMA = "repo_digest";

export type SchemaName = typeof WORKSTREAM_SUMMARY_SCHEMA | typeof REPO_DIGEST_SCHEMA;

export interface DigestTheme {
  title: string;
  /** One sentence on the intent behind the work. */
  why: string;
  /** What merged PRs changed; empty when none merged. */
  landed: string;
  /** What open PRs propose; empty when none are open. */
  inProgress: string;
  keyPrs: number[];
}

export interface DigestNote {
  pr: number;
  why: string;
}

export interface DigestAreaNote extends DigestNote {
  area: string;
}

/** Structured output for an activity digest, as the model returns it. */
export interface DigestOutput {
  headline: string;
  themes: DigestTheme[];
  notable: DigestNote[];
  mine: DigestAreaNote[];
}

export interface OutputSchema {
  name: SchemaName;
  description: string;
  /** JSON Schema for the forced tool call that carries the output. */
  inputSchema: Record<string, unknown>;
}

export const OUTPUT_SCHEMAS: Record<SchemaName, OutputSchema> = {
  [WORKSTREAM_SUMMARY_SCHEMA]: {
    name: WORKSTREAM_SUMMARY_SCHEMA,
    description: "Record the summary of a workstream of related pull requests.",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Short name for the workstream, 2 to 6 words, no trailing punctuation.",
        },
        summary: {
          type: "string",
          description: "2 to 3 plain sentences: what the work changes, why, and how far it reaches.",
        },
        status: {
          type: "string",
          description:
            "One short line on where the work stands. Only when the workstream is closed or looks tabled.",
        },
      },
      required: ["name", "summary"],
      additionalProperties: false,
    },
  },
  [REPO_DIGEST_SCHEMA]: {
    name: REPO_DIGEST_SCHEMA,
    description: "Record the digest of a repo's pull request activity.",
    inputSchema: {
      type: "object",
      properties: {
        headline: {
          type: "string",
          description: "One sentence on what the work was about. No PR counts.",
        },
        themes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              why: { type: "string" },
              landed: { type: "string" },
              inProgress: { type: "string" },
              keyPrs: { type: "array", items: { type: "integer" } },
            },
            required: ["title", "why", "landed", "inProgress", "keyPrs"],
          },
        },
        notable: {
          type: "array",
          items: {
            type: "object",
            properties: { pr: { type: "integer" }, why: { type: "string" } },
            required: ["pr", "why"],
          },
        },
        mine: {
          type: "array",
          items: {
            type: "object",
            properties: {
              pr: { type: "integer" },
              area: { type: "string" },
              why: { type: "string" },
            },
            required: ["pr", "area", "why"],
          },
        },
      },
      required: ["headline", "themes", "notable", "mine"],
    },
  },
};

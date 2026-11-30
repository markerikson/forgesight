import { describe, expect, test } from "bun:test";
import { subjectKeyFor, subjectRefCodec } from "./subject-ref.ts";

describe("subjectRefCodec", () => {
  test.each([
    ["12", "#12"],
    ["@t9", "@t9"],
  ])("parses %p to %p", (raw, ref) => {
    expect(subjectRefCodec.parse(raw)).toBe(ref);
    expect(subjectKeyFor("acme", "app", ref)).toBe(`acme/app${ref}`);
  });

  test.each([["abc"], ["@"], [""], ["12a"], [undefined], [["12"]]])("rejects %p", (raw) => {
    expect(() => subjectRefCodec.parse(raw)).toThrow();
  });

  test("serializes back to the path segment", () => {
    expect(subjectRefCodec.serialize("#12")).toBe("12");
    expect(subjectRefCodec.serialize("@t9")).toBe("@t9");
  });
});

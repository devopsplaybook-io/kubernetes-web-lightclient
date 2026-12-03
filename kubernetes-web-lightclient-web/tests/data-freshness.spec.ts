import { describe, expect, it } from "vitest";
import { FormatCacheAgeLabel } from "../services/DataFreshness";

function clock(cachedAt: string): string {
  return new Date(Date.parse(cachedAt)).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

describe("FormatCacheAgeLabel", () => {
  const cachedAt = "2026-12-03T13:42:00Z";

  it("formats a fresh entry as data-from time", () => {
    expect(FormatCacheAgeLabel(cachedAt, "fresh")).toBe(
      `data from ${clock(cachedAt)}`,
    );
  });

  it("marks a stale entry as refreshing", () => {
    expect(FormatCacheAgeLabel(cachedAt, "stale")).toBe(
      `data from ${clock(cachedAt)} (refreshing…)`,
    );
  });

  it("marks an expired entry as too old", () => {
    expect(FormatCacheAgeLabel(cachedAt, "expired")).toBe(
      `data too old (${clock(cachedAt)})`,
    );
  });

  it("returns an empty label for missing or invalid dates", () => {
    expect(FormatCacheAgeLabel("", "fresh")).toBe("");
    expect(FormatCacheAgeLabel(null, "fresh")).toBe("");
    expect(FormatCacheAgeLabel(undefined, "fresh")).toBe("");
    expect(FormatCacheAgeLabel("not-a-date", "fresh")).toBe("");
  });
});

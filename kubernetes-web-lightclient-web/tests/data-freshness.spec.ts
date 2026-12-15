import { describe, expect, it } from "vitest";
import {
  FormatCacheAgeLabel,
  FormatCacheAgeTitle,
} from "../services/DataFreshness";

function clock(cachedAt: string): string {
  return new Date(Date.parse(cachedAt)).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

describe("FormatCacheAgeLabel", () => {
  const cachedAt = "2026-12-03T13:42:00Z";
  const base = Date.parse(cachedAt);
  const at = (offsetMs: number) =>
    FormatCacheAgeLabel(cachedAt, "fresh", base + offsetMs);

  it("formats a fresh entry as a compact relative age", () => {
    expect(at(0)).toBe("just now");
    expect(at(4_000)).toBe("just now");
    expect(at(42_000)).toBe("42s ago");
    expect(at(5 * 60_000)).toBe("5m ago");
    expect(at(3 * 3_600_000)).toBe("3h ago");
    expect(at(2 * 86_400_000)).toBe("2d ago");
    expect(at(14 * 86_400_000)).toBe("2w ago");
    expect(at(90 * 86_400_000)).toBe("3mo ago");
    expect(at(2 * 365 * 86_400_000)).toBe("2y ago");
  });

  it("clamps future timestamps to just now", () => {
    expect(FormatCacheAgeLabel(cachedAt, "fresh", base - 10_000)).toBe(
      "just now",
    );
  });

  it("returns an empty label for missing or invalid dates", () => {
    expect(FormatCacheAgeLabel("", "fresh", base)).toBe("");
    expect(FormatCacheAgeLabel(null, "fresh", base)).toBe("");
    expect(FormatCacheAgeLabel(undefined, "fresh", base)).toBe("");
    expect(FormatCacheAgeLabel("not-a-date", "fresh", base)).toBe("");
  });
});

describe("FormatCacheAgeTitle", () => {
  const cachedAt = "2026-12-03T13:42:00Z";

  it("formats a fresh entry as data-from time", () => {
    expect(FormatCacheAgeTitle(cachedAt, "fresh")).toBe(
      `Data from ${clock(cachedAt)}`,
    );
  });

  it("marks a stale entry as refreshing", () => {
    expect(FormatCacheAgeTitle(cachedAt, "stale")).toBe(
      `Data from ${clock(cachedAt)} (refreshing…)`,
    );
  });

  it("marks an expired entry as too old", () => {
    expect(FormatCacheAgeTitle(cachedAt, "expired")).toBe(
      `Data too old (${clock(cachedAt)})`,
    );
  });

  it("returns an empty title for missing or invalid dates", () => {
    expect(FormatCacheAgeTitle("", "fresh")).toBe("");
    expect(FormatCacheAgeTitle(null, "fresh")).toBe("");
    expect(FormatCacheAgeTitle(undefined, "fresh")).toBe("");
    expect(FormatCacheAgeTitle("not-a-date", "fresh")).toBe("");
  });
});

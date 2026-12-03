import { describe, expect, it } from "vitest";
import {
  AppendIncrementalLog,
  CapLogLines,
  FOLLOW_BASE_INTERVAL_MS,
  FOLLOW_MAX_INTERVAL_MS,
  FollowIntervalMs,
  LastLogTimestamp,
  MAX_RENDERED_LOG_LINES,
  StripLogTimestamps,
} from "../services/LogIncremental";

describe("LastLogTimestamp", () => {
  it("returns the last timestamped line's prefix", () => {
    const text =
      "2026-12-03T10:00:01Z one\nno timestamp here\n2026-12-03T10:00:02.123Z two";
    expect(LastLogTimestamp(text)).toBe("2026-12-03T10:00:02.123Z");
  });

  it("returns null when no line carries a timestamp", () => {
    expect(LastLogTimestamp("plain line\nanother")).toBeNull();
    expect(LastLogTimestamp("")).toBeNull();
  });
});

describe("AppendIncrementalLog", () => {
  it("appends a chunk with a single separating newline", () => {
    expect(
      AppendIncrementalLog("2026-12-03T10:00:01Z one\n", "2026-12-03T10:00:02Z two"),
    ).toBe("2026-12-03T10:00:01Z one\n2026-12-03T10:00:02Z two");
  });

  it("drops the single boundary line when it repeats the last timestamp", () => {
    const previous = "2026-12-03T10:00:01Z one\n2026-12-03T10:00:02Z two\n";
    const chunk =
      "2026-12-03T10:00:02Z two\n2026-12-03T10:00:03Z three\n";
    expect(AppendIncrementalLog(previous, chunk)).toBe(
      "2026-12-03T10:00:01Z one\n2026-12-03T10:00:02Z two\n2026-12-03T10:00:03Z three\n",
    );
  });

  it("does not grow when the chunk only repeats the boundary line", () => {
    const previous = "2026-12-03T10:00:02Z two\n";
    expect(
      AppendIncrementalLog(previous, "2026-12-03T10:00:02Z two\n"),
    ).toBe(previous);
  });

  it("returns the previous text for an empty chunk and the chunk when empty", () => {
    expect(AppendIncrementalLog("existing", "")).toBe("existing");
    expect(AppendIncrementalLog("", "chunk")).toBe("chunk");
  });
});

describe("CapLogLines", () => {
  it("keeps the newest lines and the trailing newline", () => {
    const text = "a\nb\nc\nd\n";
    expect(CapLogLines(text, 2)).toBe("c\nd\n");
  });

  it("leaves short text untouched", () => {
    expect(CapLogLines("a\nb", 5)).toBe("a\nb");
    expect(CapLogLines("", 5)).toBe("");
  });

  it("uses the documented render cap", () => {
    expect(MAX_RENDERED_LOG_LINES).toBe(10000);
  });
});

describe("StripLogTimestamps", () => {
  it("drops the timestamp prefix only when present", () => {
    expect(
      StripLogTimestamps("2026-12-03T10:00:01Z one\nplain line"),
    ).toBe("one\nplain line");
  });
});

describe("FollowIntervalMs", () => {
  it("is 4s for one pod and grows 500ms per extra pod up to 8s", () => {
    expect(FollowIntervalMs(1)).toBe(FOLLOW_BASE_INTERVAL_MS);
    expect(FollowIntervalMs(2)).toBe(4500);
    expect(FollowIntervalMs(5)).toBe(6000);
    expect(FollowIntervalMs(10)).toBe(FOLLOW_MAX_INTERVAL_MS);
    expect(FollowIntervalMs(0)).toBe(FOLLOW_BASE_INTERVAL_MS);
  });
});

/**
 * Pure helpers for incremental (`--since-time`) log following. Kept free of
 * I/O so the cursor, dedupe, cap and display rules are unit-testable.
 */

export const MAX_RENDERED_LOG_LINES = 10000;

export const FOLLOW_BASE_INTERVAL_MS = 4000;
export const FOLLOW_MAX_INTERVAL_MS = 8000;
export const FOLLOW_INTERVAL_STEP_MS = 500;

const TIMESTAMP_PREFIX_REGEX = /^(\d{4}-\d{2}-\d{2}T\S+)/;
const TIMESTAMP_LINE_REGEX = /^(\d{4}-\d{2}-\d{2}T\S+)\s(.*)$/;

/**
 * Timestamp prefix of the last timestamped line, used as the `--since-time`
 * cursor. Returns null when the text carries no timestamp yet.
 */
export function LastLogTimestamp(text: string): string | null {
  const lines = (text || "").split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = TIMESTAMP_PREFIX_REGEX.exec(lines[index]);
    if (match) {
      return match[1];
    }
  }
  return null;
}

/**
 * Append an incremental chunk to the accumulated raw (timestamped) log. The
 * `--since-time` cursor is inclusive, so drop the single boundary line when the
 * chunk starts on the line already present at the end of `previous`.
 */
export function AppendIncrementalLog(previous: string, chunk: string): string {
  if (!chunk) {
    return previous || "";
  }
  if (!previous) {
    return chunk;
  }
  const chunkLines = chunk.split("\n");
  const boundary = LastLogTimestamp(previous);
  if (boundary) {
    const first = TIMESTAMP_PREFIX_REGEX.exec(chunkLines[0] || "");
    if (first && first[1] === boundary) {
      chunkLines.shift();
    }
  }
  if (chunkLines.length === 0) {
    return previous;
  }
  const base = previous.endsWith("\n") ? previous : `${previous}\n`;
  return base + chunkLines.join("\n");
}

/** Keep only the newest `maxLines` lines (oldest dropped). */
export function CapLogLines(text: string, maxLines: number): string {
  if (!text) {
    return "";
  }
  const lines = text.split("\n");
  const hadTrailingNewline =
    lines.length > 0 && lines[lines.length - 1] === "";
  const body = hadTrailingNewline ? lines.slice(0, -1) : lines;
  if (body.length <= maxLines) {
    return text;
  }
  const kept = body.slice(body.length - maxLines).join("\n");
  return hadTrailingNewline ? `${kept}\n` : kept;
}

/** Drop the RFC 3339 timestamp prefix of every line for display. */
export function StripLogTimestamps(text: string): string {
  return (text || "")
    .split("\n")
    .map((line) => {
      const match = TIMESTAMP_LINE_REGEX.exec(line);
      return match ? match[2] : line;
    })
    .join("\n");
}

/**
 * Follow interval that grows with the number of pods queried per tick:
 * 4 s for one pod, +500 ms per extra pod, capped at 8 s.
 */
export function FollowIntervalMs(podCount: number): number {
  const count = Math.max(0, (podCount || 0) - 1);
  return Math.min(
    FOLLOW_MAX_INTERVAL_MS,
    FOLLOW_BASE_INTERVAL_MS + FOLLOW_INTERVAL_STEP_MS * count,
  );
}

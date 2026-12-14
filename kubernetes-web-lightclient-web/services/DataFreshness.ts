const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
const MONTH_MS = 30 * DAY_MS;
const YEAR_MS = 365 * DAY_MS;

function parseCachedAt(cachedAt: string | null | undefined): number | null {
  if (!cachedAt) {
    return null;
  }
  const parsed = Date.parse(cachedAt);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Compact relative age shown under the refresh button. Kept pure so the
 * formatting rules are unit-testable without a server.
 */
export function FormatCacheAgeLabel(
  cachedAt: string | null | undefined,
  status: string | null | undefined,
  now: number = Date.now(),
): string {
  const parsed = parseCachedAt(cachedAt);
  if (parsed === null) {
    return "";
  }
  const elapsed = Math.max(0, now - parsed);
  if (elapsed < MINUTE_MS) {
    return elapsed < 5 * SECOND_MS
      ? "just now"
      : `${Math.floor(elapsed / SECOND_MS)}s ago`;
  }
  if (elapsed < HOUR_MS) {
    return `${Math.floor(elapsed / MINUTE_MS)}m ago`;
  }
  if (elapsed < DAY_MS) {
    return `${Math.floor(elapsed / HOUR_MS)}h ago`;
  }
  if (elapsed < WEEK_MS) {
    return `${Math.floor(elapsed / DAY_MS)}d ago`;
  }
  if (elapsed < MONTH_MS) {
    return `${Math.floor(elapsed / WEEK_MS)}w ago`;
  }
  if (elapsed < YEAR_MS) {
    return `${Math.floor(elapsed / MONTH_MS)}mo ago`;
  }
  return `${Math.floor(elapsed / YEAR_MS)}y ago`;
}

/**
 * Full freshness detail kept in the tooltip/accessible title so the compact
 * label stays uncluttered.
 */
export function FormatCacheAgeTitle(
  cachedAt: string | null | undefined,
  status: string | null | undefined,
): string {
  const parsed = parseCachedAt(cachedAt);
  if (parsed === null) {
    return "";
  }
  const time = new Date(parsed).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (status === "expired") {
    return `Data too old (${time})`;
  }
  if (status === "stale") {
    return `Data from ${time} (refreshing…)`;
  }
  return `Data from ${time}`;
}

/**
 * Human-readable label for how old the cached list data is. Kept pure so the
 * formatting rules are unit-testable without a server.
 */
export function FormatCacheAgeLabel(
  cachedAt: string | null | undefined,
  status: string | null | undefined,
  _now: number = Date.now(),
): string {
  if (!cachedAt) {
    return "";
  }
  const parsed = Date.parse(cachedAt);
  if (Number.isNaN(parsed)) {
    return "";
  }
  const time = new Date(parsed).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (status === "expired") {
    return `data too old (${time})`;
  }
  if (status === "stale") {
    return `data from ${time} (refreshing…)`;
  }
  return `data from ${time}`;
}

import { OTelLogger } from "../OTelContext";

const logger = OTelLogger().createModuleLogger("StatsInterval");

export const MIN_STATS_INTERVAL_SECONDS = 10;

/**
 * Clamp a configuration-derived interval to a sane minimum. A configured `0`
 * (or a negative/NaN value) would otherwise arm a hot loop that spawns a
 * kubectl call back to back.
 */
export function ClampStatsIntervalSeconds(
  value: unknown,
  field: string,
): number {
  const seconds = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(seconds) || seconds < MIN_STATS_INTERVAL_SECONDS) {
    logger.warn(
      `${field}=${value} is below the ${MIN_STATS_INTERVAL_SECONDS} s minimum; clamping`,
    );
    return MIN_STATS_INTERVAL_SECONDS;
  }
  return seconds;
}

/** Clamped interval in milliseconds, for `setInterval` and TTLs. */
export function StatsIntervalMs(value: unknown, field: string): number {
  return ClampStatsIntervalSeconds(value, field) * 1000;
}

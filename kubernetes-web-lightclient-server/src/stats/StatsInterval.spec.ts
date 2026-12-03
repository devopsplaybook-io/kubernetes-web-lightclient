jest.mock("../OTelContext", () => {
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  return {
    OTelLogger: () => ({
      createModuleLogger: () => logger,
    }),
  };
});

import { OTelLogger } from "../OTelContext";
import {
  ClampStatsIntervalSeconds,
  MIN_STATS_INTERVAL_SECONDS,
  StatsIntervalMs,
} from "./StatsInterval";

const mockLogger = OTelLogger().createModuleLogger("test") as unknown as {
  warn: jest.Mock;
};

describe("StatsInterval", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("clamps zero, negative, NaN and non-numeric values to the minimum", () => {
    expect(ClampStatsIntervalSeconds(0, "STATS_FETCH_FREQUENCY")).toBe(10);
    expect(ClampStatsIntervalSeconds(-5, "STATS_FETCH_FREQUENCY")).toBe(10);
    expect(ClampStatsIntervalSeconds(NaN, "STATS_FETCH_FREQUENCY")).toBe(10);
    expect(ClampStatsIntervalSeconds(undefined, "STATS_FETCH_FREQUENCY")).toBe(
      10,
    );
    expect(mockLogger.warn).toHaveBeenCalledTimes(4);
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining("STATS_FETCH_FREQUENCY"),
    );
    expect(MIN_STATS_INTERVAL_SECONDS).toBe(10);
  });

  test("keeps values at or above the minimum unchanged without a warning", () => {
    expect(ClampStatsIntervalSeconds(10, "STATS_FETCH_FREQUENCY")).toBe(10);
    expect(ClampStatsIntervalSeconds(60, "STATS_FETCH_FREQUENCY")).toBe(60);
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  test("returns milliseconds", () => {
    expect(StatsIntervalMs(60, "STATS_FETCH_FREQUENCY")).toBe(60000);
    expect(StatsIntervalMs(0, "STATS_FETCH_FREQUENCY")).toBe(10000);
  });
});

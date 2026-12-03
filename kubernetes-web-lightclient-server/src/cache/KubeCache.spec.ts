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

// SWC snapshots the value of each CommonJS export into the ES namespace
// object, so `jest.spyOn` on an import cannot reach the reference KubeCache
// holds. Mock the module instead so both share the same jest.fn wrappers.
jest.mock("fs-extra", () => {
  const actual = jest.requireActual("fs-extra");
  return {
    ...actual,
    __esModule: true,
    readJson: jest.fn(actual.readJson),
    writeJson: jest.fn(actual.writeJson),
    rename: jest.fn(actual.rename),
  };
});

import * as fse from "fs-extra";
import * as path from "path";
import * as os from "os";
import { OTelLogger } from "../OTelContext";
import { KubeCache } from "./KubeCache";

const mockLogger = OTelLogger().createModuleLogger("test") as unknown as {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
};
const readJsonMock = fse.readJson as unknown as jest.Mock;
const writeJsonMock = fse.writeJson as unknown as jest.Mock;
const renameMock = fse.rename as unknown as jest.Mock;

function entryFor(data: string, cachedAt: string, type = "pods") {
  return { data, cachedAt, type };
}

describe("KubeCache", () => {
  let cacheDir: string;
  let cache: KubeCache;

  beforeEach(async () => {
    jest.clearAllMocks();
    cacheDir = path.join(os.tmpdir(), `kube-cache-test-${Date.now()}`);
    cache = new KubeCache(cacheDir, 100); // 100ms TTL for testing
  });

  afterEach(async () => {
    await fse.remove(cacheDir);
  });

  test("should return null for missing cache entry", async () => {
    const entry = await cache.get("nonexistent");
    expect(entry).toBeNull();
  });

  test("should store and retrieve a cache entry", async () => {
    const testData = "dGVzdGRhdGE="; // base64 "testdata"
    await cache.set("pods", testData);

    const entry = await cache.get("pods");
    expect(entry).not.toBeNull();
    expect(entry!.data).toBe(testData);
    expect(entry!.type).toBe("pods");
    expect(entry!.cachedAt).toBeDefined();
  });

  test("should overwrite existing cache entry on set", async () => {
    await cache.set("pods", "ZGF0YTE=");
    await cache.set("pods", "ZGF0YTI=");

    const entry = await cache.get("pods");
    expect(entry!.data).toBe("ZGF0YTI=");
  });

  test("should detect stale cache based on TTL", async () => {
    await cache.set("pods", "dGVzdGRhdGE=");
    expect(await cache.isStale("pods")).toBe(false);

    // Wait for TTL to expire (100ms)
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await cache.isStale("pods")).toBe(true);
  });

  test("should consider missing cache as stale", async () => {
    expect(await cache.isStale("nonexistent")).toBe(true);
  });

  test("should clear a specific cache entry", async () => {
    await cache.set("pods", "dGVzdGRhdGE=");
    await cache.set("deployments", "b3RoZXI=");

    await cache.clear("pods");

    expect(await cache.get("pods")).toBeNull();
    expect(await cache.get("deployments")).not.toBeNull();
  });

  test("should clear all cache entries", async () => {
    await cache.set("pods", "ZGF0YTE=");
    await cache.set("deployments", "ZGF0YTI=");

    await cache.clearAll();

    expect(await cache.get("pods")).toBeNull();
    expect(await cache.get("deployments")).toBeNull();
  });

  test("should sanitize cache keys to prevent directory traversal", async () => {
    await cache.set("../malicious", "ZGF0YQ==");
    // The sanitized key should not traverse up directories
    expect(cache.getCacheDir()).not.toContain("malicious");
  });

  test("should use custom TTL for staleness check", async () => {
    await cache.set("pods", "dGVzdGRhdGE=");
    // Ensure set and isStale land in different milliseconds: with a fast
    // transform both can happen in the same ms, making age(0) > ttl(0) false.
    await new Promise((resolve) => setTimeout(resolve, 10));
    // With a very small TTL, the entry should be stale immediately
    expect(await cache.isStale("pods", 0)).toBe(true);
    // With a very large TTL, the entry should be fresh
    expect(await cache.isStale("pods", 60000)).toBe(false);
  });

  test("should return default TTL", () => {
    expect(cache.getDefaultTtl()).toBe(100);
  });

  test("should create cache directory on instantiation", async () => {
    const exists = await fse.pathExists(cache.getCacheDir());
    expect(exists).toBe(true);
  });

  test("should write cache entries atomically without leaving temp files", async () => {
    await cache.set("pods", "dGVzdGRhdGE=");

    const files = await fse.readdir(cache.getCacheDir());
    expect(files).toEqual(["pods.json"]);
    expect(await fse.pathExists(path.join(cache.getCacheDir(), "pods.json.tmp"))).toBe(
      false,
    );
  });

  test("should evaluate staleness on an in-memory entry without re-reading the file", async () => {
    expect(cache.isStaleEntry(null)).toBe(true);

    await cache.set("pods", "dGVzdGRhdGE=");
    const entry = await cache.get("pods");
    expect(cache.isStaleEntry(entry)).toBe(false);
    expect(cache.isStaleEntry(entry, 60000)).toBe(false);

    // Past the default 100ms TTL
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(cache.isStaleEntry(entry)).toBe(true);
    // ...but still fresh with an explicit longer TTL
    expect(cache.isStaleEntry(entry, 60000)).toBe(false);
  });

  test("should never serve a legacy secret file without the redaction marker", async () => {
    await fse.writeJson(path.join(cache.getCacheDir(), "secret.json"), {
      data: "dW5yZWRhY3RlZA==",
      cachedAt: new Date().toISOString(),
      type: "secret",
    });

    expect(await cache.get("secret")).toBeNull();
  });

  test("should mark secret entries as redacted and roundtrip them", async () => {
    await cache.set("secret", "cmVkYWN0ZWQ=");

    const entry = await cache.get("secret");
    expect(entry).not.toBeNull();
    expect(entry!.secretsRedacted).toBe(true);
    expect(entry!.data).toBe("cmVkYWN0ZWQ=");
  });

  test("should purge both legacy secret cache aliases", async () => {
    await cache.set("pods", "cG9kcw==");
    for (const type of ["secret", "secrets"]) {
      await fse.writeJson(path.join(cache.getCacheDir(), `${type}.json`), {
        data: "dW5yZWRhY3RlZA==",
        cachedAt: new Date().toISOString(),
        type,
      });
    }

    await cache.purgeLegacySecretCache();

    expect(
      await fse.pathExists(path.join(cache.getCacheDir(), "secret.json")),
    ).toBe(false);
    expect(
      await fse.pathExists(path.join(cache.getCacheDir(), "secrets.json")),
    ).toBe(false);
    expect(
      await fse.pathExists(path.join(cache.getCacheDir(), "pods.json")),
    ).toBe(true);
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.stringContaining("Purged legacy unredacted secret cache"),
    );
  });

  test("serves repeated gets from memory without re-reading the file", async () => {
    const filePath = path.join(cache.getCacheDir(), "pods.json");
    await fse.writeJson(
      filePath,
      entryFor("ZGF0YQ==", new Date().toISOString()),
    );
    readJsonMock.mockClear();

    expect((await cache.get("pods"))?.data).toBe("ZGF0YQ==");
    expect((await cache.get("pods"))?.data).toBe("ZGF0YQ==");
    expect(readJsonMock).toHaveBeenCalledTimes(1);
  });

  test("clear drops the in-memory copy so a rewritten file is re-read", async () => {
    await cache.set("pods", "ZGF0YTE=");
    await cache.clear("pods");
    await fse.writeJson(
      path.join(cache.getCacheDir(), "pods.json"),
      entryFor("ZGF0YTI=", new Date().toISOString()),
    );

    expect((await cache.get("pods"))?.data).toBe("ZGF0YTI=");
  });

  test("clearAll drops every in-memory copy", async () => {
    await cache.set("pods", "ZGF0YTE=");
    await cache.clearAll();
    await fse.writeJson(
      path.join(cache.getCacheDir(), "pods.json"),
      entryFor("ZGF0YTI=", new Date().toISOString()),
    );

    expect((await cache.get("pods"))?.data).toBe("ZGF0YTI=");
  });

  test("treats an unparsable cachedAt as stale and expired", () => {
    const bad = entryFor("ZGF0YQ==", "not-a-timestamp");

    expect(cache.getEntryAgeMs(bad)).toBeNull();
    expect(cache.getEntryAgeMs(null)).toBeNull();
    expect(cache.isStaleEntry(bad)).toBe(true);
    expect(cache.isEntryExpired(bad)).toBe(true);
  });

  test("computes the entry age and the expiry boundary", () => {
    const cachedAt = new Date(Date.now() - 1000).toISOString();
    const entry = entryFor("ZGF0YQ==", cachedAt);

    const age = cache.getEntryAgeMs(entry);
    expect(age).not.toBeNull();
    expect(age as number).toBeGreaterThanOrEqual(1000);

    expect(cache.isEntryExpired(entry, 60000)).toBe(false);
    expect(cache.isEntryExpired(entry, 0)).toBe(true);
  });

  test("uses the effective maximum age (never below the TTL)", () => {
    const shortMax = new KubeCache(cacheDir, 5000, 1000);
    expect(shortMax.getMaxAge()).toBe(5000);
    const longMax = new KubeCache(cacheDir, 1000, 60000);
    expect(longMax.getMaxAge()).toBe(60000);
  });

  test("reconfigure swaps the freshness window and expiry", async () => {
    cache.reconfigure(60000, 120000);
    expect(cache.getDefaultTtl()).toBe(60000);
    expect(cache.getMaxAge()).toBe(120000);

    await cache.set("pods", "ZGF0YQ==");
    await new Promise((resolve) => setTimeout(resolve, 150));
    // Older than the initial 100ms TTL, still inside the new 60s one.
    expect(await cache.isStale("pods")).toBe(false);
    expect(cache.isEntryExpired(await cache.get("pods"), 100)).toBe(true);
    expect(cache.isEntryExpired(await cache.get("pods"))).toBe(false);

    // The maximum age never drops below the TTL.
    cache.reconfigure(60000, 1000);
    expect(cache.getDefaultTtl()).toBe(60000);
    expect(cache.getMaxAge()).toBe(60000);
  });

  test("two concurrent writes use distinct temp files and leave no tmp behind", async () => {
    writeJsonMock.mockClear();
    await Promise.all([
      cache.set("pods", "ZGF0YTE="),
      cache.set("pods", "ZGF0YTI="),
    ]);

    const tempPaths = writeJsonMock.mock.calls.map((call) => String(call[0]));
    expect(tempPaths).toHaveLength(2);
    expect(tempPaths[0]).not.toBe(tempPaths[1]);
    for (const tempPath of tempPaths) {
      expect(tempPath).toMatch(/\.tmp$/);
    }
    const files = await fse.readdir(cache.getCacheDir());
    expect(files).toEqual(["pods.json"]);
  });

  test("logs a warning (not an error) and cleans the temp file when rename fails", async () => {
    renameMock.mockImplementationOnce(() =>
      Promise.reject(new Error("rename failed")),
    );

    await cache.set("pods", "ZGF0YQ==");

    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining("rename failed"),
    );
    expect(mockLogger.error).not.toHaveBeenCalled();
    const files = await fse.readdir(cache.getCacheDir());
    expect(files.filter((file) => file.endsWith(".tmp"))).toEqual([]);
    expect(files).not.toContain("pods.json");
  });
});

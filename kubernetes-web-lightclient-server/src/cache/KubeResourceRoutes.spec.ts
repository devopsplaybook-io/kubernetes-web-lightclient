import Fastify from "fastify";
import * as fse from "fs-extra";
import * as os from "os";
import * as path from "path";
import { KubeResourceRoutes } from "./KubeResourceRoutes";
import { KubeCache } from "./KubeCache";

jest.mock("../OTelContext", () => {
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  return {
    OTelTracer: () => ({
      startSpan: () => ({ setAttribute: jest.fn(), end: jest.fn() }),
    }),
    OTelLogger: () => ({
      createModuleLogger: () => logger,
    }),
  };
});

import { OTelLogger } from "../OTelContext";

const mockLogger = OTelLogger().createModuleLogger("test") as unknown as {
  error: jest.Mock;
  warn: jest.Mock;
};

const mockExecuteGetRequest = jest.fn();

jest.mock("../kubectl/KubeCtlExecutor", () => ({
  KubeCtlExecutorGetInstance: () => ({
    executeGetRequest: mockExecuteGetRequest,
    executeCommand: jest.fn(),
  }),
}));

jest.mock("@devopsplaybook.io/common-utils", () => ({
  AuthGetLiveUser: jest.fn(),
  AuthHasScope: jest.fn(async () => {}),
}));

import { AuthGetLiveUser, AuthHasScope } from "@devopsplaybook.io/common-utils";

const authMock = AuthGetLiveUser as unknown as jest.Mock;
const authHasScopeMock = AuthHasScope as unknown as jest.Mock;

const INJECTION_PAYLOADS = [
  "pods\nid",
  "pods;id${IFS}-u",
  "pods$(id)",
  "pods`id`",
  "pods|id",
  "pods&id",
];

function buildApp(cache: KubeCache): ReturnType<typeof Fastify> {
  const app = Fastify();
  const routes = new KubeResourceRoutes(cache);
  app.register(routes.getRoutes.bind(routes), { prefix: "/api/resources" });
  return app;
}

describe("KubeResourceRoutes", () => {
  let app: ReturnType<typeof Fastify>;
  let cacheDir: string;
  let cache: KubeCache;

  beforeEach(async () => {
    jest.clearAllMocks();
    authMock.mockResolvedValue({ id: "11111111-1111-4111-8111-111111111111" });
    mockExecuteGetRequest.mockResolvedValue("COMPRESSED_DATA");
    cacheDir = path.join(os.tmpdir(), `kube-resource-routes-test-${Date.now()}`);
    cache = new KubeCache(cacheDir, 30000);
    app = buildApp(cache);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    await fse.remove(cacheDir);
  });

  test("rejects unauthenticated requests with 401", async () => {
    authMock.mockResolvedValue(null);
    const res = await app.inject({
      method: "GET",
      url: "/api/resources/data/pod",
    });
    expect(res.statusCode).toBe(401);
    expect(mockExecuteGetRequest).not.toHaveBeenCalled();
  });

  test.each(INJECTION_PAYLOADS)(
    "rejects injection payload type %j with 400",
    async (payload) => {
      const res = await app.inject({
        method: "GET",
        url: `/api/resources/data/${encodeURIComponent(payload)}`,
      });
      expect(res.statusCode).toBe(400);
      expect(mockExecuteGetRequest).not.toHaveBeenCalled();
    },
  );

  test("rejects unknown resource types with 400", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/resources/data/unknownthing",
    });
    expect(res.statusCode).toBe(400);
    expect(mockExecuteGetRequest).not.toHaveBeenCalled();
  });

  test("accepts a whitelisted resource type and caches the result", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/resources/data/pod",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toBe("COMPRESSED_DATA");
    expect(res.json().status).toBe("fresh");
    expect(mockExecuteGetRequest).toHaveBeenCalledWith("pod");

    // Second call is served from the fresh cache without re-executing
    const res2 = await app.inject({
      method: "GET",
      url: "/api/resources/data/pod",
    });
    expect(res2.statusCode).toBe(200);
    expect(res2.json().status).toBe("fresh");
    expect(mockExecuteGetRequest).toHaveBeenCalledTimes(1);
  });

  test("serves stale data and refreshes in the background", async () => {
    // Pre-fill the cache with an already stale entry (TTL 0)
    await cache.set("pod", "OLD_DATA");
    await app.close();
    cache = new KubeCache(cacheDir, 0);
    app = buildApp(cache);
    await app.ready();

    const res = await app.inject({
      method: "GET",
      url: "/api/resources/data/pod",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toBe("OLD_DATA");
    expect(res.json().status).toBe("stale");

    // The background refresh must eventually update the cache
    await new Promise((resolve) => setTimeout(resolve, 50));
    const entry = await cache.get("pod");
    expect(entry?.data).toBe("COMPRESSED_DATA");
  });

  test("returns a sanitized 503 when the kubectl fetch fails", async () => {
    mockExecuteGetRequest.mockRejectedValue(
      new Error("kubectl failed: secret-token-value"),
    );
    const res = await app.inject({
      method: "GET",
      url: "/api/resources/data/pod",
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({
      error: "Failed to fetch resource data",
      requestId: expect.any(String),
    });
    expect(JSON.stringify(res.json())).not.toContain("secret-token-value");
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining("secret-token-value"),
    );
  });

  test("returns 429 when the request queue is full", async () => {
    mockExecuteGetRequest.mockRejectedValue(
      Object.assign(new Error("Request queue is full"), {
        code: "REQUEST_QUEUE_FULL",
      }),
    );
    const res = await app.inject({
      method: "GET",
      url: "/api/resources/data/pod",
    });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({
      error: "Server is busy, please retry",
      requestId: expect.any(String),
    });
  });

  test("serves events through the cached pipeline", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/resources/data/events",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("fresh");
    expect(res.json().data).toBe("COMPRESSED_DATA");
    expect(mockExecuteGetRequest).toHaveBeenCalledWith("events");
  });

  test("force=true clears the cache before fetching", async () => {
    await cache.set("pod", "OLD_DATA");
    const res = await app.inject({
      method: "GET",
      url: "/api/resources/data/pod?force=true",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toBe("COMPRESSED_DATA");
    expect(res.json().status).toBe("fresh");
    expect(mockExecuteGetRequest).toHaveBeenCalledTimes(1);
  });

  test("rejects force=true for a non-admin and leaves the cache untouched", async () => {
    await cache.set("pod", "OLD_DATA");
    const clearSpy = jest.spyOn(cache, "clear");
    authHasScopeMock
      // k8s:read passes, the admin guard denies
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(async (_req, res) => {
        res.status(403).send({ error: "Access Denied", code: "FORBIDDEN" });
        throw new Error("Access Denied");
      });

    const res = await app.inject({
      method: "GET",
      url: "/api/resources/data/pod?force=true",
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "Access Denied", code: "FORBIDDEN" });
    expect(clearSpy).not.toHaveBeenCalled();
    expect(mockExecuteGetRequest).not.toHaveBeenCalled();
    const entry = await cache.get("pod");
    expect(entry?.data).toBe("OLD_DATA");
  });

  test("serves normal reads without force for a k8s:read user", async () => {
    authHasScopeMock.mockResolvedValueOnce(undefined);
    const res = await app.inject({
      method: "GET",
      url: "/api/resources/data/pod",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toBe("COMPRESSED_DATA");
  });

  test("fresh responses carry cachedAt and ageMs", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/resources/data/pod",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("fresh");
    expect(typeof body.cachedAt).toBe("string");
    expect(typeof body.ageMs).toBe("number");
    expect(body.ageMs).toBeGreaterThanOrEqual(0);
  });

  test("stale responses carry cachedAt and ageMs", async () => {
    await cache.set("pod", "OLD_DATA");
    await app.close();
    cache = new KubeCache(cacheDir, 0);
    app = buildApp(cache);
    await app.ready();

    const res = await app.inject({
      method: "GET",
      url: "/api/resources/data/pod",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("stale");
    expect(body.data).toBe("OLD_DATA");
    expect(typeof body.cachedAt).toBe("string");
    expect(typeof body.ageMs).toBe("number");
  });

  test("answers expired without data past the maximum age and refreshes once", async () => {
    await app.close();
    // Effective max age is max(maxAge, ttl) = 100ms
    cache = new KubeCache(cacheDir, 100, 100);
    const oldCachedAt = new Date(Date.now() - 60000).toISOString();
    await fse.writeJson(path.join(cache.getCacheDir(), "pod.json"), {
      data: "OLD_DATA",
      cachedAt: oldCachedAt,
      type: "pod",
    });
    // Keep the background refresh pending so the throttle can be observed
    let resolveFetch: (value: string) => void = () => {};
    mockExecuteGetRequest.mockReturnValue(
      new Promise<string>((resolve) => {
        resolveFetch = resolve;
      }),
    );
    app = buildApp(cache);
    await app.ready();

    const first = await app.inject({
      method: "GET",
      url: "/api/resources/data/pod",
    });
    expect(first.statusCode).toBe(200);
    const firstBody = first.json();
    expect(firstBody.status).toBe("expired");
    expect(firstBody.data).toBeUndefined();
    expect(firstBody.cachedAt).toBe(oldCachedAt);
    expect(typeof firstBody.ageMs).toBe("number");

    // A second expired read must not start a duplicate background refresh
    const second = await app.inject({
      method: "GET",
      url: "/api/resources/data/pod",
    });
    expect(second.json().status).toBe("expired");
    expect(mockExecuteGetRequest).toHaveBeenCalledTimes(1);

    resolveFetch("NEW_DATA");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const entry = await cache.get("pod");
    expect(entry?.data).toBe("NEW_DATA");
  });

  test("treats an unparsable cachedAt as expired", async () => {
    await app.close();
    cache = new KubeCache(cacheDir, 30000, 30000);
    await fse.writeJson(path.join(cache.getCacheDir(), "pod.json"), {
      data: "OLD_DATA",
      cachedAt: "not-a-timestamp",
      type: "pod",
    });
    app = buildApp(cache);
    await app.ready();

    const res = await app.inject({
      method: "GET",
      url: "/api/resources/data/pod",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("expired");
    expect(body.data).toBeUndefined();
    expect(body.ageMs).toBeUndefined();
  });

  test("keeps serving an expired answer when the background refresh fails", async () => {
    await app.close();
    cache = new KubeCache(cacheDir, 100, 100);
    await fse.writeJson(path.join(cache.getCacheDir(), "pod.json"), {
      data: "OLD_DATA",
      cachedAt: new Date(Date.now() - 60000).toISOString(),
      type: "pod",
    });
    mockExecuteGetRequest.mockRejectedValue(new Error("kubectl down"));
    app = buildApp(cache);
    await app.ready();

    const res = await app.inject({
      method: "GET",
      url: "/api/resources/data/pod",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("expired");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining("kubectl down"),
    );
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

vi.mock("axios", () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    isAxiosError: vi.fn(),
  },
}));

vi.mock("~~/services/AuthService", () => ({
  AuthService: { getAuthHeader: vi.fn(async () => ({})) },
}));

vi.mock("~~/services/Config", () => ({
  default: { get: vi.fn(async () => ({ SERVER_URL: "/api" })) },
}));

vi.mock("~~/services/ResourceService", () => ({
  ResourceService: {
    getDataUrl: vi.fn(),
    getUserSelections: vi.fn(async () => []),
  },
}));

vi.mock("~~/services/KubernetesUtils", () => ({
  handleStaleObjectError: vi.fn(async () => false),
}));

vi.mock("~/services/Utils", () => ({
  UtilsDecompressData: vi.fn(async (value: string) => value),
}));

const mockCurrentUser = vi.hoisted(() => ({ hasAdminScope: false }));

vi.mock("~~/stores/CurrentUserStore", () => ({
  CurrentUserStore: () => mockCurrentUser,
}));

import { KubernetesObjectStore } from "~~/stores/KubernetesObjectStore";
import { ResourceService } from "~~/services/ResourceService";
import axios from "axios";

function makePods() {
  return [
    {
      metadata: { name: "web-1", namespace: "prod" },
      status: { phase: "Running" },
    },
    {
      metadata: { name: "api-1", namespace: "prod" },
      status: { phase: "Running" },
    },
    {
      metadata: { name: "web-2", namespace: "dev" },
      status: { phase: "Running" },
    },
  ];
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mockCurrentUser.hasAdminScope = false;
});

describe("KubernetesObjectStore.applyFilter", () => {
  it("filters by keyword and namespace and mirrors the legacy key", async () => {
    const store = KubernetesObjectStore();
    store.dataFull.pod = makePods();
    store.filter.namespace = "prod";
    store.filter.keyword = "web";

    await store.applyFilter("pod");

    expect(store.data.pod.map((pod: any) => pod.metadata.name)).toEqual([
      "web-1",
    ]);
    expect(store.data.pods.map((pod: any) => pod.metadata.name)).toEqual([
      "web-1",
    ]);
  });

  it("returns every item when no filter is active", async () => {
    const store = KubernetesObjectStore();
    store.dataFull.pod = makePods();

    await store.applyFilter("pod");

    expect(store.data.pod).toHaveLength(3);
  });

  it("serializes each item only once across keyword changes on the same refresh", async () => {
    const store = KubernetesObjectStore();
    store.dataFull.pod = makePods();
    const stringifySpy = vi.spyOn(JSON, "stringify");

    store.filter.keyword = "web";
    await store.applyFilter("pod");
    expect(stringifySpy).toHaveBeenCalledTimes(3);

    store.filter.keyword = "api";
    await store.applyFilter("pod");
    expect(stringifySpy).toHaveBeenCalledTimes(3);

    expect(store.data.pod.map((pod: any) => pod.metadata.name)).toEqual([
      "api-1",
    ]);
    stringifySpy.mockRestore();
  });

  it("rebuilds the index after a refresh replaces the items array", async () => {
    const store = KubernetesObjectStore();
    store.dataFull.pod = makePods();
    store.filter.keyword = "web";
    await store.applyFilter("pod");

    store.dataFull.pod = makePods();
    const stringifySpy = vi.spyOn(JSON, "stringify");
    await store.applyFilter("pod");
    expect(stringifySpy).toHaveBeenCalledTimes(3);
    stringifySpy.mockRestore();
  });
});

describe("KubernetesObjectStore permission errors", () => {
  function forbidden(url: string): unknown {
    return {
      isAxiosError: true,
      message: "Request failed with status code 403",
      config: { url, data: {} },
      response: { status: 403, data: { error: "Forbidden" } },
    };
  }

  it("records the scope needed for the failed request only on a 403", () => {
    const store = KubernetesObjectStore();

    expect(store.recordPermissionError(forbidden("/api/kubectl/logs"))).toBe(
      true,
    );
    expect(store.permissionError).toBe("k8s:read");

    store.clearPermissionError();
    expect(store.permissionError).toBeNull();

    expect(store.recordPermissionError(new Error("network down"))).toBe(false);
    expect(store.permissionError).toBeNull();
  });

  it("maps list refresh 403s to the admin scope", () => {
    const store = KubernetesObjectStore();

    store.recordPermissionError(forbidden("/api/resources/refresh"));

    expect(store.permissionError).toBe("admin");
  });
});

describe("KubernetesObjectStore per-type loading state", () => {
  function forbidden(url: string): unknown {
    return {
      isAxiosError: true,
      message: "Request failed with status code 403",
      config: { url, data: {} },
      response: { status: 403, data: { error: "Forbidden" } },
    };
  }

  const axiosGet = axios.get as unknown as ReturnType<typeof vi.fn>;
  const getDataUrl = ResourceService.getDataUrl as unknown as ReturnType<
    typeof vi.fn
  >;

  function cachedResponse(items: any[]) {
    return { data: { data: JSON.stringify({ items }), status: "fresh" } };
  }

  beforeEach(() => {
    getDataUrl.mockResolvedValue("http://api/resources/data/pod");
  });

  it("sets and clears loadingTypes around a cached fetch", async () => {
    axiosGet.mockResolvedValue(cachedResponse([{ metadata: { name: "pod-a" } }]));
    const store = KubernetesObjectStore();

    const request = store.getObjectCached("pod");
    expect(store.loadingTypes.pod).toBe(true);

    await request;
    expect(store.loadingTypes.pod).toBe(false);
    expect(store.loadErrors.pod).toBeUndefined();
    expect(store.dataFull.pod).toHaveLength(1);
  });

  it("records a per-type load error and clears it after a successful fetch", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    axiosGet.mockRejectedValueOnce(new Error("network down"));
    const store = KubernetesObjectStore();

    await store.getObjectCached("pod");

    expect(store.loadingTypes.pod).toBe(false);
    expect(store.loadErrors.pod).toBe("Could not load pod data.");

    axiosGet.mockResolvedValue(cachedResponse([]));
    await store.getObjectCached("pod");

    expect(store.loadErrors.pod).toBeUndefined();
  });

  it("records only the permission error on a 403", async () => {
    axiosGet.mockRejectedValueOnce(forbidden("/api/resources/data/pod"));
    const store = KubernetesObjectStore();

    await store.getObjectCached("pod");

    expect(store.permissionError).toBe("k8s:read");
    expect(store.loadErrors.pod).toBeUndefined();
    expect(store.loadingTypes.pod).toBe(false);
  });

  it("tracks loadingTypes for non-cached commands too", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = KubernetesObjectStore();
    store.dataFull.pod = [];

    store.getObjectFull = vi.fn().mockRejectedValueOnce(new Error("boom"));
    store.getObject("pod", { command: "describe", argument: "pod-a" });
    expect(store.loadingTypes.pod).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.loadingTypes.pod).toBe(false);
    expect(store.loadErrors.pod).toBe("Could not load pod data.");
  });
});

describe("KubernetesObjectStore cache freshness", () => {
  const axiosGet = axios.get as unknown as ReturnType<typeof vi.fn>;
  const getDataUrl = ResourceService.getDataUrl as unknown as ReturnType<
    typeof vi.fn
  >;

  beforeEach(() => {
    getDataUrl.mockResolvedValue("http://api/resources/data/pod");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("records cachedAt and status on a fresh response", async () => {
    axiosGet.mockResolvedValue({
      data: {
        data: JSON.stringify({ items: [{ metadata: { name: "pod-a" } }] }),
        cachedAt: "2026-12-03T10:00:00Z",
        ageMs: 1200,
        status: "fresh",
      },
    });
    const store = KubernetesObjectStore();

    await store.getObjectCached("pod");

    expect(store.cachedAtByType.pod).toBe("2026-12-03T10:00:00Z");
    expect(store.statusByType.pod).toBe("fresh");
    expect(store.dataFull.pod).toHaveLength(1);
    expect(store.loading).toBe(false);
  });

  it("records the stale status", async () => {
    vi.useFakeTimers();
    axiosGet.mockResolvedValue({
      data: {
        data: JSON.stringify({ items: [{ metadata: { name: "pod-a" } }] }),
        cachedAt: "2026-12-03T10:00:00Z",
        status: "stale",
      },
    });
    const store = KubernetesObjectStore();

    await store.getObjectCached("pod");

    expect(store.statusByType.pod).toBe("stale");
    expect(store.cachedAtByType.pod).toBe("2026-12-03T10:00:00Z");
  });

  it("empties the list on an expired response without a payload and retries", async () => {
    vi.useFakeTimers();
    axiosGet.mockResolvedValue({
      data: {
        cachedAt: "2026-12-03T10:00:00Z",
        ageMs: 3600001,
        status: "expired",
      },
    });
    const store = KubernetesObjectStore();

    await store.getObjectCached("pod");

    expect(store.dataFull.pod).toEqual([]);
    expect(store.data.pod).toEqual([]);
    expect(store.statusByType.pod).toBe("expired");
    expect(store.cachedAtByType.pod).toBe("2026-12-03T10:00:00Z");
    // A retry is pending, so the type stays loading.
    expect(store.loadingTypes.pod).toBe(true);
    expect(store.loading).toBe(true);
    expect(store.hasEverLoaded).toBe(true);
    expect(store.loadErrors.pod).toBeUndefined();

    // The bounded retries fire after each 2s delay, then settle.
    axiosGet.mockClear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(axiosGet).toHaveBeenCalledTimes(1);
    expect(store.loadingTypes.pod).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(axiosGet).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(axiosGet).toHaveBeenCalledTimes(3);
    expect(store.loadingTypes.pod).toBe(false);
    expect(store.loading).toBe(false);

    // Budget exhausted: no further background retries.
    await vi.advanceTimersByTimeAsync(10000);
    expect(axiosGet).toHaveBeenCalledTimes(3);
  });

  it("keeps loading while the backend answers loading and gives up after the budget", async () => {
    vi.useFakeTimers();
    axiosGet.mockResolvedValue({ data: { status: "loading" } });
    const store = KubernetesObjectStore();

    await store.getObjectCached("pod");

    expect(store.statusByType.pod).toBe("loading");
    expect(store.loadingTypes.pod).toBe(true);
    expect(store.loading).toBe(true);

    axiosGet.mockClear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(axiosGet).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4000);
    expect(axiosGet).toHaveBeenCalledTimes(3);
    expect(store.loadingTypes.pod).toBe(false);
    expect(store.loading).toBe(false);
  });
});

describe("KubernetesObjectStore overlapping per-type requests", () => {
  const axiosGet = axios.get as unknown as ReturnType<typeof vi.fn>;
  const getDataUrl = ResourceService.getDataUrl as unknown as ReturnType<
    typeof vi.fn
  >;

  function cachedResponse(items: any[]) {
    return { data: { data: JSON.stringify({ items }), status: "fresh" } };
  }

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  beforeEach(() => {
    getDataUrl.mockImplementation(
      async (type: string) => `http://api/resources/data/${type}`,
    );
  });

  it("keeps global loading true until every in-flight type settles", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const podDeferred = deferred<any>();
    const deploymentDeferred = deferred<any>();
    axiosGet.mockImplementation((url: string) =>
      url.endsWith("/pod") ? podDeferred.promise : deploymentDeferred.promise,
    );
    const store = KubernetesObjectStore();

    const podRequest = store.getObjectCached("pod");
    const deploymentRequest = store.getObjectCached("deployment");
    expect(store.loadingTypes.pod).toBe(true);
    expect(store.loadingTypes.deployment).toBe(true);
    expect(store.loading).toBe(true);

    podDeferred.resolve(cachedResponse([{ metadata: { name: "pod-a" } }]));
    await podRequest;
    expect(store.loadingTypes.pod).toBe(false);
    expect(store.loadingTypes.deployment).toBe(true);
    expect(store.loading).toBe(true);

    deploymentDeferred.reject(new Error("network down"));
    await deploymentRequest;
    expect(store.loadingTypes.deployment).toBe(false);
    expect(store.loading).toBe(false);
    expect(store.loadErrors.deployment).toBe(
      "Could not load deployment data.",
    );
    expect(store.loadErrors.pod).toBeUndefined();
    errorSpy.mockRestore();
  });

  it("keeps retrying the original type after the user switched object type", async () => {
    vi.useFakeTimers();
    let podCalls = 0;
    axiosGet.mockImplementation(async (url: string) => {
      if (url.endsWith("/pod")) {
        podCalls += 1;
        if (podCalls === 1) {
          return {
            data: {
              data: JSON.stringify({
                items: [{ metadata: { name: "old-pod" } }],
              }),
              cachedAt: "2026-12-03T10:00:00Z",
              status: "stale",
            },
          };
        }
        return cachedResponse([{ metadata: { name: "new-pod" } }]);
      }
      return cachedResponse([{ metadata: { name: "deploy-a" } }]);
    });
    const store = KubernetesObjectStore();

    await store.getObject("pod", store.defaultListPayload("pod"));
    expect(store.statusByType.pod).toBe("stale");
    expect(store.loadingTypes.pod).toBe(true);
    expect(store.lastCall.type).toBe("pod");

    await store.getObject(
      "deployment",
      store.defaultListPayload("deployment"),
    );
    expect(store.lastCall.type).toBe("deployment");
    expect(store.loadingTypes.deployment).toBe(false);
    expect(store.loadingTypes.pod).toBe(true);
    expect(store.loading).toBe(true);

    // The pod retry fires even though the user is now viewing deployments.
    await vi.advanceTimersByTimeAsync(2000);
    expect(podCalls).toBe(2);
    expect(store.statusByType.pod).toBe("fresh");
    expect(store.loadingTypes.pod).toBe(false);
    expect(store.dataFull.pod.map((pod: any) => pod.metadata.name)).toEqual([
      "new-pod",
    ]);
    expect(
      store.dataFull.deployment.map((item: any) => item.metadata.name),
    ).toEqual(["deploy-a"]);
    expect(store.loading).toBe(false);
  });

  it("cancels a pending retry and clears loading on a terminal error", async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    axiosGet
      .mockResolvedValueOnce({
        data: {
          data: JSON.stringify({
            items: [{ metadata: { name: "old-pod" } }],
          }),
          cachedAt: "2026-12-03T10:00:00Z",
          status: "stale",
        },
      })
      .mockRejectedValueOnce(new Error("network down"));
    const store = KubernetesObjectStore();

    await store.getObjectCached("pod");
    expect(store.loadingTypes.pod).toBe(true);

    await vi.advanceTimersByTimeAsync(2000);
    expect(axiosGet).toHaveBeenCalledTimes(2);
    expect(store.loadingTypes.pod).toBe(false);
    expect(store.loading).toBe(false);
    expect(store.loadErrors.pod).toBe("Could not load pod data.");

    await vi.advanceTimersByTimeAsync(10000);
    expect(axiosGet).toHaveBeenCalledTimes(2);
    errorSpy.mockRestore();
  });

  it("cancels the pending retry when refreshType reloads the type", async () => {
    vi.useFakeTimers();
    axiosGet
      .mockResolvedValueOnce({
        data: {
          data: JSON.stringify({ items: [] }),
          cachedAt: "2026-12-03T10:00:00Z",
          status: "stale",
        },
      })
      .mockResolvedValue(cachedResponse([{ metadata: { name: "pod-a" } }]));
    const store = KubernetesObjectStore();

    await store.getObjectCached("pod");
    expect(store.loadingTypes.pod).toBe(true);

    await store.refreshType("pod");
    expect(store.statusByType.pod).toBe("fresh");
    expect(store.loadingTypes.pod).toBe(false);

    axiosGet.mockClear();
    await vi.advanceTimersByTimeAsync(10000);
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it("cancels a pending retry when invalidateAndRefresh is called", async () => {
    vi.useFakeTimers();
    axiosGet
      .mockResolvedValueOnce({
        data: {
          data: JSON.stringify({ items: [] }),
          cachedAt: "2026-12-03T10:00:00Z",
          status: "stale",
        },
      })
      .mockResolvedValue(cachedResponse([{ metadata: { name: "pod-a" } }]));
    const store = KubernetesObjectStore();

    await store.getObjectCached("pod");
    expect(store.loadingTypes.pod).toBe(true);

    await store.invalidateAndRefresh("pod");
    expect(store.statusByType.pod).toBe("fresh");
    expect(store.loadingTypes.pod).toBe(false);

    axiosGet.mockClear();
    await vi.advanceTimersByTimeAsync(10000);
    expect(axiosGet).not.toHaveBeenCalled();
  });

  it("uses the cached path for non-cluster-scoped default list payloads", () => {
    const store = KubernetesObjectStore();
    expect(store.defaultListPayload("pod")).toEqual({
      object: "pod",
      command: "get",
      argument: "-A",
    });
    expect(store.defaultListPayload("namespace")).toEqual({
      object: "namespace",
      command: "get",
      argument: "",
    });
    expect(store.defaultListPayload("customresourcedefinition")).toEqual({
      object: "customresourcedefinition",
      command: "get",
      argument: "",
    });
  });
});

describe("KubernetesObjectStore forced cache refresh", () => {
  const axiosGet = axios.get as unknown as ReturnType<typeof vi.fn>;
  const getDataUrl = ResourceService.getDataUrl as unknown as ReturnType<
    typeof vi.fn
  >;

  function cachedResponse() {
    return { data: { data: JSON.stringify({ items: [] }), status: "fresh" } };
  }

  beforeEach(() => {
    axiosGet.mockResolvedValue(cachedResponse());
    getDataUrl.mockResolvedValue("http://api/resources/data/pod");
  });

  it("requests a forced URL after a refresh for an admin", async () => {
    mockCurrentUser.hasAdminScope = true;
    const store = KubernetesObjectStore();

    await store.invalidateAndRefresh("pod");

    expect(getDataUrl).toHaveBeenCalledWith("pod", true);
  });

  it("omits force for a non-admin and still reloads", async () => {
    mockCurrentUser.hasAdminScope = false;
    const store = KubernetesObjectStore();

    await store.invalidateAndRefresh("pod");

    expect(getDataUrl).toHaveBeenCalledWith("pod", false);
    expect(getDataUrl).toHaveBeenCalledTimes(1);
  });

  it("uses the cached path for admin type switches (refreshType)", async () => {
    mockCurrentUser.hasAdminScope = true;
    const store = KubernetesObjectStore();

    await store.refreshType("pod");

    expect(getDataUrl).toHaveBeenCalledWith("pod", false);
    expect(getDataUrl).not.toHaveBeenCalledWith("pod", true);
  });

  it("never forces for a non-admin type switch (refreshType)", async () => {
    mockCurrentUser.hasAdminScope = false;
    const store = KubernetesObjectStore();

    await store.refreshType("pod");

    expect(getDataUrl).toHaveBeenCalledWith("pod", false);
    expect(getDataUrl).not.toHaveBeenCalledWith("pod", true);
  });

  it("queues a forced refresh behind a pending request for the same type", async () => {
    mockCurrentUser.hasAdminScope = true;
    let resolveFirst!: (value: any) => void;
    let resolveSecond!: (value: any) => void;
    const first = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    const second = new Promise((resolve) => {
      resolveSecond = resolve;
    });
    axiosGet
      .mockImplementationOnce(() => first)
      .mockImplementationOnce(() => second);
    const store = KubernetesObjectStore();

    const pending = store.getObjectCached("pod");
    await vi.waitFor(() => expect(axiosGet).toHaveBeenCalledTimes(1));
    expect(getDataUrl).toHaveBeenCalledTimes(1);
    expect(getDataUrl).toHaveBeenLastCalledWith("pod", false);

    const queued = store.getObjectCached("pod", true);
    await queued;
    expect(getDataUrl).toHaveBeenCalledTimes(1);

    resolveFirst({
      data: { data: JSON.stringify({ items: [] }), status: "fresh" },
    });
    await vi.waitFor(() => expect(getDataUrl).toHaveBeenCalledTimes(2));
    expect(getDataUrl).toHaveBeenLastCalledWith("pod", true);

    resolveSecond({
      data: {
        data: JSON.stringify({ items: [{ metadata: { name: "fresh-pod" } }] }),
        status: "fresh",
      },
    });
    await pending;
    expect(store.dataFull.pod.map((pod: any) => pod.metadata.name)).toEqual([
      "fresh-pod",
    ]);
    expect(store.loadingTypes.pod).toBe(false);
    expect(store.loading).toBe(false);
  });
});

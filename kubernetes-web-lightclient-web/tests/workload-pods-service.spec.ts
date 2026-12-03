import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadTypeItems: vi.fn(),
  post: vi.fn(),
}));

vi.mock("axios", () => ({
  default: {
    post: mocks.post,
    isAxiosError: (error: any) => !!error?.isAxiosError,
  },
}));

vi.mock("../services/Config", () => ({
  default: { get: vi.fn(async () => ({ SERVER_URL: "/api" })) },
}));

vi.mock("../services/AuthService", () => ({
  AuthService: { getAuthHeader: vi.fn(async () => ({})) },
}));

vi.mock("../services/Utils", () => ({
  UtilsDecompressData: vi.fn(async (value: string) => value),
}));

vi.mock("../services/GlobalSearchService", () => ({
  LoadTypeItems: mocks.loadTypeItems,
}));

import {
  FetchWorkloadPods,
  FilterItemsByNamespace,
  GetList,
} from "../services/WorkloadPodsService";

const pod = (
  name: string,
  namespace: string,
  labels: Record<string, string>,
  ownerUids: string[] = [],
) => ({
  metadata: {
    name,
    namespace,
    uid: `uid-${name}`,
    labels,
    ownerReferences: ownerUids.map((uid) => ({ uid })),
  },
});

function mockWorkload(workload: any) {
  mocks.post.mockResolvedValue({ data: { result: JSON.stringify(workload) } });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GetList / FilterItemsByNamespace", () => {
  it("scopes the cached list to a namespace", async () => {
    mocks.loadTypeItems.mockResolvedValue([
      { metadata: { name: "a", namespace: "default" } },
      { metadata: { name: "b", namespace: "other" } },
    ]);

    await expect(GetList("pod", "default")).resolves.toEqual([
      { metadata: { name: "a", namespace: "default" } },
    ]);
    expect(mocks.loadTypeItems).toHaveBeenCalledWith("pod");
  });

  it("returns the whole list when no namespace is given", () => {
    const items = [
      { metadata: { name: "a", namespace: "default" } },
      { metadata: { name: "b", namespace: "other" } },
    ];
    expect(FilterItemsByNamespace(items, "")).toEqual(items);
    expect(FilterItemsByNamespace(undefined as never, "default")).toEqual([]);
  });
});

describe("FetchWorkloadPods", () => {
  it("reads the pod list from LoadTypeItems and only the manifest via kubectl", async () => {
    mockWorkload({
      kind: "Deployment",
      metadata: { name: "web", namespace: "default", uid: "dep-uid" },
      spec: { selector: { matchLabels: { app: "web" } } },
    });
    mocks.loadTypeItems.mockResolvedValue([
      pod("web-1", "default", { app: "web" }),
      pod("web-2", "other", { app: "web" }),
      pod("api-1", "default", { app: "api" }),
    ]);

    const result = await FetchWorkloadPods({
      kind: "deployment",
      name: "web",
      namespace: "default",
    });

    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post.mock.calls[0][1]).toMatchObject({
      object: "deployment",
      command: "get",
      namespace: "default",
      argument: "web",
    });
    expect(mocks.loadTypeItems).toHaveBeenCalledWith("pod");
    expect(result.strategy).toBe("selector");
    expect(result.pods.map((item) => item.metadata.name)).toEqual(["web-1"]);
  });

  it("falls back to the owner chain through ReplicaSets when the selector misses", async () => {
    mockWorkload({
      kind: "Deployment",
      metadata: { name: "web", namespace: "default", uid: "dep-uid" },
      spec: { selector: { matchLabels: { app: "web" } } },
    });
    mocks.loadTypeItems.mockImplementation(async (type: string) => {
      if (type === "replicaset") {
        return [
          {
            metadata: {
              name: "web-rs",
              namespace: "default",
              uid: "rs-uid",
              ownerReferences: [{ uid: "dep-uid" }],
            },
          },
        ];
      }
      return [pod("web-1", "default", { app: "old" }, ["rs-uid"])];
    });

    const result = await FetchWorkloadPods({
      kind: "deployment",
      name: "web",
      namespace: "default",
    });

    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.loadTypeItems).toHaveBeenCalledWith("replicaset");
    expect(result.strategy).toBe("owner");
    expect(result.pods.map((item) => item.metadata.name)).toEqual(["web-1"]);
  });

  it("resolves a CronJob through its Jobs", async () => {
    mockWorkload({
      kind: "CronJob",
      metadata: { name: "cron", namespace: "default", uid: "cj-uid" },
      spec: {},
    });
    mocks.loadTypeItems.mockImplementation(async (type: string) => {
      if (type === "job") {
        return [
          {
            metadata: {
              name: "cron-job",
              namespace: "default",
              uid: "job-uid",
              ownerReferences: [{ uid: "cj-uid" }],
            },
          },
        ];
      }
      return [pod("cron-pod", "default", {}, ["job-uid"])];
    });

    const result = await FetchWorkloadPods({
      kind: "cronjob",
      name: "cron",
      namespace: "default",
    });

    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.loadTypeItems).toHaveBeenCalledWith("job");
    expect(result.pods.map((item) => item.metadata.name)).toEqual(["cron-pod"]);
  });
});

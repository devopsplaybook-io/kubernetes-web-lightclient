import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getObjectJson: vi.fn(),
  loadTypeItems: vi.fn(),
  fetchWorkloadPods: vi.fn(),
  postKubectl: vi.fn(),
}));

vi.mock("../services/ManifestService", () => ({
  getObjectJson: mocks.getObjectJson,
}));

vi.mock("../services/GlobalSearchService", () => ({
  LoadTypeItems: mocks.loadTypeItems,
}));

vi.mock("../services/WorkloadPodsService", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../services/WorkloadPodsService")>();
  return {
    ...actual,
    FetchWorkloadPods: mocks.fetchWorkloadPods,
    PostKubectl: mocks.postKubectl,
  };
});

import { FetchRelatedObjects } from "../services/RelatedObjectsService";

const TYPES = [
  { id: "pod", name: "Pod" },
  { id: "service", name: "Service" },
  { id: "ingress", name: "Ingress" },
  { id: "event", name: "Event" },
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("FetchRelatedObjects list reads", () => {
  it("resolves Service sections from the cached list endpoint, not kubectl", async () => {
    mocks.getObjectJson.mockResolvedValue({
      kind: "Service",
      metadata: { name: "web", namespace: "default", uid: "svc-uid" },
      spec: { selector: { app: "web" } },
    });
    mocks.loadTypeItems.mockImplementation(async (type: string) => {
      if (type === "pod") {
        return [
          {
            metadata: {
              name: "p1",
              namespace: "default",
              labels: { app: "web" },
            },
          },
          {
            metadata: {
              name: "p2",
              namespace: "other",
              labels: { app: "web" },
            },
          },
          {
            metadata: {
              name: "p3",
              namespace: "default",
              labels: { app: "api" },
            },
          },
        ];
      }
      if (type === "ingress") {
        return [
          {
            metadata: { name: "web-ing", namespace: "default" },
            spec: { defaultBackend: { service: { name: "web" } } },
          },
          { metadata: { name: "other-ing", namespace: "default" }, spec: {} },
        ];
      }
      return [];
    });

    const result = await FetchRelatedObjects({
      objectType: "service",
      namespace: "default",
      name: "web",
      types: TYPES,
    });

    expect(mocks.getObjectJson).toHaveBeenCalledTimes(1);
    expect(mocks.getObjectJson).toHaveBeenCalledWith(
      "service",
      "default",
      "web",
    );
    expect(mocks.postKubectl).not.toHaveBeenCalled();
    expect(mocks.loadTypeItems).toHaveBeenCalledWith("pod");
    expect(mocks.loadTypeItems).toHaveBeenCalledWith("ingress");
    expect(result.pods.map((pod) => pod.metadata.name)).toEqual(["p1"]);
    expect(result.ingresses.map((item) => item.metadata.name)).toEqual([
      "web-ing",
    ]);
    expect(result.errors).toEqual([]);
  });

  it("scopes ConfigMap usage pods to the object namespace", async () => {
    mocks.getObjectJson.mockResolvedValue({
      kind: "ConfigMap",
      metadata: { name: "shared", namespace: "default", uid: "cm-uid" },
      data: {},
    });
    const podUsing = (name: string, namespace: string) => ({
      metadata: { name, namespace },
      spec: {
        containers: [
          { name: "app", envFrom: [{ configMapRef: { name: "shared" } }] },
        ],
      },
    });
    mocks.loadTypeItems.mockResolvedValue([
      podUsing("a", "default"),
      podUsing("b", "other"),
    ]);

    const result = await FetchRelatedObjects({
      objectType: "configmap",
      namespace: "default",
      name: "shared",
      types: TYPES,
    });

    expect(result.usedByPods.map((pod) => pod.metadata.name)).toEqual(["a"]);
    expect(mocks.postKubectl).not.toHaveBeenCalled();
  });
});

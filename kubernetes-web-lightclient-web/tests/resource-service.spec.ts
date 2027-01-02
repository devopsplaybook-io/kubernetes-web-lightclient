import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("axios", () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn() },
}));

vi.mock("../services/AuthService", () => ({
  AuthService: { getAuthHeader: vi.fn(async () => ({})) },
}));

vi.mock("../services/Config.ts", () => ({
  default: { get: async () => ({ SERVER_URL: "http://server.test/api" }) },
}));

import axios from "axios";
import { ResourceService } from "../services/ResourceService";

const axiosGet = axios.get as unknown as ReturnType<typeof vi.fn>;
const axiosPut = axios.put as unknown as ReturnType<typeof vi.fn>;
const axiosPost = axios.post as unknown as ReturnType<typeof vi.fn>;

const selectionsPayload = {
  selectedIds: ["pod", "deployment"],
  listPreferences: { pod: { sortBy: "name", sortDir: "asc" } },
};

const SAMPLE_TYPES = [
  {
    id: "pod",
    name: "Pods",
    namespaced: true,
    isCrd: false,
    group: "",
    deletable: true,
  },
];

beforeEach(() => {
  axiosGet.mockReset();
  axiosPut.mockReset();
  axiosPost.mockReset();
  ResourceService.clearSelectionsCache();
  ResourceService.clearAvailableTypesCache();
});

describe("ResourceService selections cache", () => {
  it("shares one selections GET between selectedIds and listPreferences", async () => {
    axiosGet.mockResolvedValue({ data: selectionsPayload });

    const selectedIds = await ResourceService.getUserSelections();
    const listPreferences = await ResourceService.getUserListPreferences();

    expect(selectedIds).toEqual(["pod", "deployment"]);
    expect(listPreferences).toEqual({ pod: { sortBy: "name", sortDir: "asc" } });
    expect(axiosGet).toHaveBeenCalledTimes(1);
    expect(axiosGet).toHaveBeenCalledWith(
      "http://server.test/api/resources/selections",
      expect.anything(),
    );
  });

  it("shares one selections GET across concurrent callers", async () => {
    axiosGet.mockResolvedValue({ data: selectionsPayload });

    const [selectedIds, listPreferences] = await Promise.all([
      ResourceService.getUserSelections(),
      ResourceService.getUserListPreferences(),
    ]);

    expect(selectedIds).toEqual(["pod", "deployment"]);
    expect(listPreferences).toEqual({ pod: { sortBy: "name", sortDir: "asc" } });
    expect(axiosGet).toHaveBeenCalledTimes(1);
  });

  it("defaults missing fields when the selections payload is empty", async () => {
    axiosGet.mockResolvedValue({ data: {} });

    expect(await ResourceService.getUserSelections()).toEqual([]);
    expect(await ResourceService.getUserListPreferences()).toEqual({});
    expect(axiosGet).toHaveBeenCalledTimes(1);
  });

  it("clears the cache when the selections fetch rejects", async () => {
    axiosGet
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ data: selectionsPayload });

    await expect(ResourceService.getUserSelections()).rejects.toThrow(
      "offline",
    );

    expect(await ResourceService.getUserSelections()).toEqual([
      "pod",
      "deployment",
    ]);
    expect(axiosGet).toHaveBeenCalledTimes(2);
  });

  it("clears the cache after saving selections", async () => {
    axiosGet.mockResolvedValue({ data: selectionsPayload });
    axiosPut.mockResolvedValue({});

    await ResourceService.getUserSelections();
    await ResourceService.saveUserSelections(["pod"]);

    await ResourceService.getUserSelections();
    expect(axiosGet).toHaveBeenCalledTimes(2);
  });

  it("clears the cache after saving list preferences", async () => {
    axiosGet.mockResolvedValue({ data: selectionsPayload });
    axiosPut.mockResolvedValue({});

    await ResourceService.getUserListPreferences();
    await ResourceService.saveUserListPreferences({
      pod: { sortBy: "restarts" },
    });

    await ResourceService.getUserListPreferences();
    expect(axiosGet).toHaveBeenCalledTimes(2);
  });
});

describe("ResourceService catalog cache", () => {
  it("memoizes the resource catalog and refetches only when forced", async () => {
    axiosGet.mockResolvedValue({ data: { types: SAMPLE_TYPES } });

    await ResourceService.getAvailableTypes();
    await ResourceService.getAvailableTypes();
    expect(axiosGet).toHaveBeenCalledTimes(1);

    await ResourceService.getAvailableTypes(true);
    expect(axiosGet).toHaveBeenCalledTimes(2);
    expect(axiosGet).toHaveBeenCalledWith(
      "http://server.test/api/resources/types",
      expect.anything(),
    );
  });

  it("performs one selections GET and one types GET for a page load", async () => {
    axiosGet.mockImplementation(async (url: string) => {
      if (url.endsWith("/resources/types")) {
        return { data: { types: SAMPLE_TYPES } };
      }
      return { data: selectionsPayload };
    });

    await ResourceService.getAvailableTypes();
    await ResourceService.getUserSelections();
    await ResourceService.getUserListPreferences();

    const urls = axiosGet.mock.calls.map(([url]) => url);
    expect(urls.filter((url) => url.endsWith("/resources/types"))).toEqual([
      "http://server.test/api/resources/types",
    ]);
    expect(urls.filter((url) => url.endsWith("/resources/selections"))).toEqual([
      "http://server.test/api/resources/selections",
    ]);
  });

  it("updates the memoized catalog after a CRD refresh", async () => {
    const refreshedTypes = [
      ...SAMPLE_TYPES,
      {
        id: "customresource",
        name: "Custom Resources",
        namespaced: true,
        isCrd: true,
        group: "example.io",
        deletable: false,
      },
    ];
    axiosPost.mockResolvedValue({ data: { types: refreshedTypes } });

    const types = await ResourceService.refreshTypes();
    expect(types).toEqual(refreshedTypes);
    expect(axiosPost).toHaveBeenCalledWith(
      "http://server.test/api/resources/refresh",
      {},
      expect.anything(),
    );

    expect(await ResourceService.getAvailableTypes()).toEqual(refreshedTypes);
    expect(axiosGet).not.toHaveBeenCalled();
  });
});

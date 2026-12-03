import type { Span } from "@opentelemetry/sdk-trace";
import * as fse from "fs-extra";
import * as os from "os";
import * as path from "path";
import type { Config } from "../Config";
import { PodResourceMeasurement } from "../model/PodResourceMeasurement";
import { StatsNodeMesurement } from "../model/StatsNodeMesurement";

const mockSpan = {
  end: jest.fn(),
  setAttribute: jest.fn(),
};

jest.mock("../OTelContext", () => ({
  OTelLogger: () => ({
    createModuleLogger: () => ({
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    }),
  }),
  OTelTracer: () => ({
    startSpan: () => mockSpan,
  }),
}));

const mockCronSchedule = jest.fn();
const mockCronValidate = jest.fn();

jest.mock("node-cron", () => ({
  schedule: (...args: unknown[]) => mockCronSchedule(...args),
  validate: (...args: unknown[]) => mockCronValidate(...args),
}));

const mockLlmIsEnabled = jest.fn(() => true);
const mockLlmRequest = jest.fn();
const mockNotificationsIsEnabled = jest.fn(() => false);
const mockNotificationsInfo = jest.fn(async (..._args: unknown[]) => true);

jest.mock("@devopsplaybook.io/common-utils", () => ({
  LLMClient: jest.fn(() => ({
    isEnabled: () => mockLlmIsEnabled(),
    request: (messages: unknown) => mockLlmRequest(messages),
  })),
  NotificationsClient: jest.fn(() => ({
    isEnabled: () => mockNotificationsIsEnabled(),
    info: (...args: unknown[]) => mockNotificationsInfo(...args),
  })),
}));

const mockStatsDataGet = jest.fn(async () => []);
const mockPodResourcesGet = jest.fn(async () => []);
const mockKubernetesCommand = jest.fn(async (_args: string[]) =>
  JSON.stringify({ items: [] }),
);

jest.mock("./StatsData", () => ({
  StatsDataGet: () => mockStatsDataGet(),
  PodResourcesGet: () => mockPodResourcesGet(),
  kubernetesCommand: (args: string[]) => mockKubernetesCommand(args),
}));

import { LLMClient } from "@devopsplaybook.io/common-utils";
import {
  BuildNotificationSource,
  BuildRecommendationSummary,
  GetLatestNodeStats,
  ParseRecommendationResponse,
  RecommendationGenerate,
  RecommendationGetCached,
  RecommendationIsGenerating,
  StatsDataRecommendationInit,
  StatsDataRecommendationReconfigure,
} from "./StatsDataRecommendation";

const llmClientMock = LLMClient as unknown as jest.Mock;

const mockCronTask = () => ({ stop: jest.fn(), destroy: jest.fn() });

const PREVIOUS_RECOMMENDATION = {
  generatedAt: "2026-10-01T00:00:00.000Z",
  analysis: "previous analysis",
  recommendations: "previous recommendations",
};

describe("StatsDataRecommendation", () => {
  describe("GetLatestNodeStats", () => {
    test("keeps only the most recent measurement per node", () => {
      const stats = [
        new StatsNodeMesurement({
          node: "node-1",
          cpuUsage: 10,
          memoryUsage: 20,
          pods: 3,
          timestamp: new Date("2026-08-01T10:00:00Z"),
          podRestarts: 0,
        }),
        new StatsNodeMesurement({
          node: "node-1",
          cpuUsage: 50,
          memoryUsage: 60,
          pods: 4,
          timestamp: new Date("2026-08-01T11:00:00Z"),
          podRestarts: 1,
        }),
        new StatsNodeMesurement({
          node: "node-2",
          cpuUsage: 30,
          memoryUsage: 40,
          pods: 5,
          timestamp: new Date("2026-08-01T10:30:00Z"),
          podRestarts: 0,
        }),
      ];
      const latest = GetLatestNodeStats(stats);
      expect(latest).toHaveLength(2);
      const node1 = latest.find((s) => s.node === "node-1");
      expect(node1?.cpuUsage).toBe(50);
      expect(node1?.pods).toBe(4);
    });
  });

  describe("BuildRecommendationSummary", () => {
    function pod(
      name: string,
      namespace: string,
      cpuUsage: string | null = null,
      memoryUsage: string | null = null,
    ): PodResourceMeasurement {
      return new PodResourceMeasurement({
        name,
        namespace,
        node: "node-1",
        cpuRequest: "100m",
        cpuLimit: "500m",
        memoryRequest: null,
        memoryLimit: null,
        cpuUsage,
        memoryUsage,
        timestamp: new Date("2026-08-01T10:00:00Z"),
      });
    }

    test("aggregates namespaces and hides pod names by default", () => {
      const nodeStats = [
        new StatsNodeMesurement({
          node: "node-1",
          cpuUsage: 12.34,
          memoryUsage: null,
          pods: 18,
          timestamp: new Date("2026-08-01T10:00:00Z"),
          podRestarts: 2,
        }),
      ];
      const podStatuses = new Map([
        ["default/app-pod", { status: "Running", restarts: 3 }],
      ]);

      const summary = BuildRecommendationSummary(
        nodeStats,
        [pod("app-pod", "default", "45m", "200Mi")],
        podStatuses,
      );

      expect(summary).toContain("Nodes: 1, Pods: 1, Namespaces: 1");
      expect(summary).toContain("node=node-1 cpu=12.3% pods=18 podRestarts=2");
      expect(summary).toContain(
        "ns=default pods=1 restarts=3 cpuUse=45m memUse=200.00Mi",
      );
      expect(summary).toContain(
        "pod=#1 ns=default status=Running restarts=3 cpuUse=45m memUse=200.00Mi",
      );
      // Pod names never leave the cluster unless explicitly enabled.
      expect(summary).not.toContain("app-pod");
      expect(summary).not.toContain("memReq=");
    });

    test("includes pod names when explicitly requested", () => {
      const summary = BuildRecommendationSummary(
        [],
        [pod("app-pod", "default", "45m", "200Mi")],
        new Map([["default/app-pod", { status: "Running", restarts: 3 }]]),
        { includePodNames: true },
      );
      expect(summary).toContain("pod=#1 ns=default name=app-pod");
    });

    test("omits status and usage when they are unknown", () => {
      const summary = BuildRecommendationSummary(
        [],
        [pod("app-pod", "default")],
        new Map(),
      );
      expect(summary).toContain("pod=#1 ns=default restarts=0");
      expect(summary).not.toContain("status=");
      expect(summary).not.toContain("cpuUse=");
      expect(summary).not.toContain("memUse=");
    });

    test("caps nodes and namespaces to topN", () => {
      const nodeStats = ["n1", "n2", "n3"].map(
        (node, index) =>
          new StatsNodeMesurement({
            node,
            cpuUsage: 10 * (index + 1),
            memoryUsage: 5,
            pods: 1,
            timestamp: new Date("2026-08-01T10:00:00Z"),
            podRestarts: 0,
          }),
      );
      const pods = [
        pod("a", "ns-a"),
        pod("b", "ns-b"),
        pod("c", "ns-c"),
      ];
      const summary = BuildRecommendationSummary(
        nodeStats,
        pods,
        new Map(),
        { topN: 2 },
      );

      // Highest CPU nodes are kept (n3, n2), the lowest (n1) is dropped.
      expect(summary).toContain("node=n3");
      expect(summary).toContain("node=n2");
      expect(summary).not.toContain("node=n1");
      // Only two namespace lines are emitted (plus the header line).
      const namespaceLines = summary
        .split("\n")
        .filter((line) => line.startsWith("ns="));
      expect(namespaceLines).toHaveLength(2);
    });

    test("caps pod offenders to topN and orders them by restarts, memory then cpu", () => {
      const pods = [
        pod("low-restarts", "default", "10m", "100Mi"),
        pod("high-memory", "default", "10m", "300Mi"),
        pod("high-restarts", "default", "10m", "50Mi"),
      ];
      const statuses = new Map([
        ["default/low-restarts", { status: "Running", restarts: 1 }],
        ["default/high-memory", { status: "Running", restarts: 1 }],
        ["default/high-restarts", { status: "Running", restarts: 5 }],
      ]);

      const summary = BuildRecommendationSummary([], pods, statuses, {
        includePodNames: true,
        topN: 2,
      });

      expect(summary).toContain("name=high-restarts");
      expect(summary).toContain("name=high-memory");
      expect(summary).not.toContain("name=low-restarts");
      // Restarts ordering: the high-restarts pod is rank #1.
      expect(summary).toContain("pod=#1 ns=default name=high-restarts");
    });

    test("truncates the summary to maxChars with an explicit marker", () => {
      const pods: PodResourceMeasurement[] = [];
      const statuses = new Map<
        string,
        { status: string; restarts: number }
      >();
      for (let i = 0; i < 300; i++) {
        const name = `pod-${i}`;
        pods.push(pod(name, `ns-${i}`, "10m", "100Mi"));
        statuses.set(`ns-${i}/${name}`, { status: "Running", restarts: i });
      }

      const summary = BuildRecommendationSummary([], pods, statuses, {
        includePodNames: true,
        maxChars: 1000,
      });

      expect(summary.length).toBeLessThanOrEqual(1000);
      expect(summary).toContain("summary truncated");
    });
  });

  describe("BuildNotificationSource", () => {
    test("appends a normalized application name as suffix", () => {
      expect(BuildNotificationSource("Kubernetes")).toBe(
        "kubernetes-web-lightclient-kubernetes",
      );
      expect(BuildNotificationSource("Kubernetes Web")).toBe(
        "kubernetes-web-lightclient-kubernetes-web",
      );
    });

    test("returns the plain service name when the application name is not set", () => {
      expect(BuildNotificationSource(undefined)).toBe(
        "kubernetes-web-lightclient",
      );
      expect(BuildNotificationSource("")).toBe("kubernetes-web-lightclient");
      expect(BuildNotificationSource("   ")).toBe("kubernetes-web-lightclient");
    });

    test("trims surrounding whitespace and normalizes separators", () => {
      expect(BuildNotificationSource("  Kubernetes Web  ")).toBe(
        "kubernetes-web-lightclient-kubernetes-web",
      );
      expect(BuildNotificationSource("Kubernetes_Web")).toBe(
        "kubernetes-web-lightclient-kubernetes-web",
      );
    });
  });

  describe("ParseRecommendationResponse", () => {
    test("splits analysis and recommendations sections", () => {
      const content =
        "## Analysis\nThe cluster looks healthy.\n\n" +
        "## Recommendations\n- Set resource requests\n- Check restarts";
      const parsed = ParseRecommendationResponse(content);
      expect(parsed.analysis).toBe("The cluster looks healthy.");
      expect(parsed.recommendations).toBe(
        "- Set resource requests\n- Check restarts",
      );
    });

    test("keeps all lines of a multi-line analysis section", () => {
      const content =
        "## Analysis\nLine one.\nLine two.\n\nLine three.\n\n" +
        "## Recommendations\n- First\n- Second";
      const parsed = ParseRecommendationResponse(content);
      expect(parsed.analysis).toBe("Line one.\nLine two.\n\nLine three.");
      expect(parsed.recommendations).toBe("- First\n- Second");
    });

    test("keeps multi-line content when no recommendations section exists", () => {
      const content = "## Analysis\nLine one.\nLine two.\nLine three.";
      const parsed = ParseRecommendationResponse(content);
      expect(parsed.analysis).toBe("Line one.\nLine two.\nLine three.");
      expect(parsed.recommendations).toBe("");
    });

    test("falls back to full content when sections are missing", () => {
      const content = "Everything seems fine.";
      const parsed = ParseRecommendationResponse(content);
      expect(parsed.analysis).toBe("Everything seems fine.");
      expect(parsed.recommendations).toBe("");
    });
  });

  describe("RecommendationGenerate", () => {
    let tmpDir: string;

    function testConfig(): Config {
      return {
        DATA_DIR: tmpDir,
        LLM_RECOMMENDATIONS_ENABLED: true,
        LLM_RECOMMENDATIONS_CRON: "not-a-valid-cron",
        LLM_API_KEY: "test-key",
        LLM_API_URL: "http://localhost:11434",
        LLM_MODEL: "test-model",
        NOTIFICATIONS_API: "",
        NOTIFICATIONS_TOKEN: "",
        APPLICATION_TITLE: "Test",
      } as unknown as Config;
    }

    beforeEach(async () => {
      jest.clearAllMocks();
      mockCronValidate.mockReturnValue(false);
      mockCronSchedule.mockImplementation(() => mockCronTask());
      tmpDir = await fse.mkdtemp(path.join(os.tmpdir(), "recommendation-spec-"));
      // Preload a cached recommendation so Init does not trigger a stray
      // initial generation
      await fse.writeJson(
        path.join(tmpDir, "llm-recommendation.json"),
        PREVIOUS_RECOMMENDATION,
      );
      mockLlmIsEnabled.mockReturnValue(true);
      mockNotificationsIsEnabled.mockReturnValue(false);
      mockStatsDataGet.mockResolvedValue([]);
      mockPodResourcesGet.mockResolvedValue([]);
      mockKubernetesCommand.mockResolvedValue(JSON.stringify({ items: [] }));
      await StatsDataRecommendationInit(
        mockSpan as unknown as Span,
        testConfig(),
      );
    });

    afterEach(async () => {
      await fse.remove(tmpDir);
    });

    test("collapses two concurrent generations into a single LLM request", async () => {
      let releaseLlm!: (value: { content: string }) => void;
      mockLlmRequest.mockImplementation(
        () =>
          new Promise((resolve) => {
            releaseLlm = resolve;
          }),
      );

      const first = RecommendationGenerate();
      const second = RecommendationGenerate();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(RecommendationIsGenerating()).toBe(true);
      expect(mockLlmRequest).toHaveBeenCalledTimes(1);

      releaseLlm({
        content:
          "## Analysis\nCluster is healthy.\n\n## Recommendations\n- Nothing to do",
      });
      await Promise.all([first, second]);

      expect(RecommendationIsGenerating()).toBe(false);
      expect(mockLlmRequest).toHaveBeenCalledTimes(1);
      expect((await RecommendationGetCached())?.analysis).toBe(
        "Cluster is healthy.",
      );
    });

    test("keeps multi-line analysis sections through the generation pipeline", async () => {
      mockLlmRequest.mockResolvedValue({
        content:
          "## Analysis\nFirst line.\nSecond line.\nThird line.\n\n" +
          "## Recommendations\n- First recommendation\n- Second recommendation",
      });

      await RecommendationGenerate();

      const cached = await RecommendationGetCached();
      expect(cached?.analysis).toBe("First line.\nSecond line.\nThird line.");
      expect(cached?.recommendations).toBe(
        "- First recommendation\n- Second recommendation",
      );

      const persisted = await fse.readJson(
        path.join(tmpDir, "llm-recommendation.json"),
      );
      expect(persisted.analysis).toBe("First line.\nSecond line.\nThird line.");
    });

    test("keeps the previous recommendation when the LLM call fails", async () => {
      mockLlmRequest.mockRejectedValue(new Error("LLM unavailable"));

      await RecommendationGenerate();

      const cached = await RecommendationGetCached();
      expect(cached?.analysis).toBe(PREVIOUS_RECOMMENDATION.analysis);
      expect(cached?.recommendations).toBe(
        PREVIOUS_RECOMMENDATION.recommendations,
      );

      const persisted = await fse.readJson(
        path.join(tmpDir, "llm-recommendation.json"),
      );
      expect(persisted.analysis).toBe(PREVIOUS_RECOMMENDATION.analysis);
    });

    test("keeps the previous recommendation when the response is too short", async () => {
      mockLlmRequest.mockResolvedValue({ content: "too short" });

      await RecommendationGenerate();

      expect((await RecommendationGetCached())?.analysis).toBe(
        PREVIOUS_RECOMMENDATION.analysis,
      );
    });

    test("caches the recommendation even when the notification fails", async () => {
      mockNotificationsIsEnabled.mockReturnValue(true);
      mockNotificationsInfo.mockRejectedValue(new Error("notification down"));
      mockLlmRequest.mockResolvedValue({
        content:
          "## Analysis\nAll good everywhere.\n\n## Recommendations\n- Keep going",
      });

      await RecommendationGenerate();

      expect(mockNotificationsInfo).toHaveBeenCalledTimes(1);
      expect((await RecommendationGetCached())?.analysis).toBe(
        "All good everywhere.",
      );
    });
  });

  describe("reconfiguration", () => {
    let tmpDir: string;

    function testConfig(overrides: Partial<Config> = {}): Config {
      return {
        DATA_DIR: tmpDir,
        LLM_RECOMMENDATIONS_ENABLED: true,
        LLM_RECOMMENDATIONS_CRON: "0 8 * * 1",
        LLM_API_KEY: "initial-key",
        LLM_API_URL: "http://initial",
        LLM_MODEL: "initial-model",
        LLM_REQUEST_TIMEOUT_MS: 60000,
        NOTIFICATIONS_API: "",
        NOTIFICATIONS_TOKEN: "",
        APPLICATION_TITLE: "Test",
        ...overrides,
      } as unknown as Config;
    }

    beforeEach(async () => {
      jest.clearAllMocks();
      mockCronValidate.mockReturnValue(true);
      mockCronSchedule.mockImplementation(() => mockCronTask());
      tmpDir = await fse.mkdtemp(
        path.join(os.tmpdir(), "recommendation-reconfigure-spec-"),
      );
      mockLlmIsEnabled.mockReturnValue(true);
      mockNotificationsIsEnabled.mockReturnValue(false);
      await fse.writeJson(
        path.join(tmpDir, "llm-recommendation.json"),
        PREVIOUS_RECOMMENDATION,
      );
    });

    afterEach(async () => {
      await fse.remove(tmpDir);
    });

    test("recreates the clients and re-arms the cron with new settings", async () => {
      await StatsDataRecommendationInit(
        mockSpan as unknown as Span,
        testConfig(),
      );
      const firstTask = mockCronSchedule.mock.results[0].value as ReturnType<
        typeof mockCronTask
      >;

      StatsDataRecommendationReconfigure(
        testConfig({
          LLM_API_KEY: "new-key",
          LLM_API_URL: "http://new",
          LLM_MODEL: "new-model",
          LLM_RECOMMENDATIONS_CRON: "0 9 * * 2",
        }),
      );

      expect(firstTask.stop).toHaveBeenCalledTimes(1);
      expect(firstTask.destroy).toHaveBeenCalledTimes(1);
      expect(mockCronSchedule).toHaveBeenCalledTimes(2);
      expect(mockCronSchedule).toHaveBeenLastCalledWith(
        "0 9 * * 2",
        expect.any(Function),
      );
      expect(llmClientMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          apiKey: "new-key",
          apiUrl: "http://new",
          model: "new-model",
          timeoutMs: 60000,
        }),
      );
    });

    test("applies the configured LLM outbound timeout", async () => {
      await StatsDataRecommendationInit(
        mockSpan as unknown as Span,
        testConfig(),
      );

      StatsDataRecommendationReconfigure(
        testConfig({ LLM_REQUEST_TIMEOUT_MS: 5000 }),
      );

      expect(llmClientMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ timeoutMs: 5000 }),
      );
    });

    test("stops the cron without scheduling when recommendations are disabled", async () => {
      await StatsDataRecommendationInit(
        mockSpan as unknown as Span,
        testConfig(),
      );
      const firstTask = mockCronSchedule.mock.results[0].value as ReturnType<
        typeof mockCronTask
      >;

      StatsDataRecommendationReconfigure(
        testConfig({ LLM_RECOMMENDATIONS_ENABLED: false }),
      );

      expect(firstTask.stop).toHaveBeenCalledTimes(1);
      expect(firstTask.destroy).toHaveBeenCalledTimes(1);
      expect(mockCronSchedule).toHaveBeenCalledTimes(1);
    });

    test("defers the initial generation and runs it only when nothing is cached", async () => {
      await fse.remove(path.join(tmpDir, "llm-recommendation.json"));
      mockCronValidate.mockReturnValue(false);
      jest.resetModules();
      const fresh =
        require("./StatsDataRecommendation") as typeof import("./StatsDataRecommendation");

      await fresh.StatsDataRecommendationInit(
        mockSpan as unknown as Span,
        testConfig(),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mockLlmRequest).not.toHaveBeenCalled();

      mockLlmRequest.mockResolvedValue({
        content:
          "## Analysis\nFresh start.\n\n## Recommendations\n- All good",
      });
      fresh.StatsDataRecommendationStartInitialGeneration();
      for (let i = 0; i < 50 && fresh.RecommendationIsGenerating(); i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      expect(mockLlmRequest).toHaveBeenCalledTimes(1);
      expect((await fresh.RecommendationGetCached())?.analysis).toBe(
        "Fresh start.",
      );
    });
  });
});

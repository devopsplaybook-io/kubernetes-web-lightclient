import * as fse from "fs-extra";
import { randomUUID } from "node:crypto";
import * as path from "path";
import { Config } from "../Config";
import { PodResourceMeasurement } from "../model/PodResourceMeasurement";
import { PodUsageStats } from "../model/PodUsageStats";
import { OTelLogger, OTelMeter, OTelTracer } from "../OTelContext";
import { BuildEtag } from "./StatsEtag";
import { StatsIntervalMs } from "./StatsInterval";
import { kubernetesCommand } from "./StatsDataUtils";

let podResources: PodResourceMeasurement[] = [];
let podUsageStats: Map<string, PodUsageStats> = new Map();
let running = false;
let intervalHandle: NodeJS.Timeout | null = null;
const logger = OTelLogger().createModuleLogger("StatsDataPodUsage");
const POD_USAGE_STATS_FILE = "pod-usage-stats.json";

// Both payloads are produced by the same capture, so they share one version.
const instanceId = randomUUID();
let captureVersion = 0;

/**
 * Prepare state and arm the capture interval. The initial capture is run
 * separately (after the HTTP listener is up) so startup never blocks.
 */
export async function StatsDataPodUsageSetup(config: Config): Promise<void> {
  await fse.ensureDir(config.DATA_DIR);
  const filePath = path.join(config.DATA_DIR, POD_USAGE_STATS_FILE);
  podUsageStats = await loadPodUsageStats(filePath);

  StatsDataNamespaceMetricsSetup();

  StatsDataPodUsageReconfigure(config);
}

/**
 * Register the per-namespace consumption gauges. Their values are aggregated
 * from the pod usage already captured by this module, so no extra kubectl
 * call is needed.
 */
function StatsDataNamespaceMetricsSetup(): void {
  OTelMeter().createObservableGauge(
    "kubernetes.stats.namespaces.cpu",
    (observableResult) => {
      for (const [namespace, usage] of AggregateNamespaceUsage()) {
        if (usage.cpu !== null) {
          observableResult.observe(usage.cpu, { namespace });
        }
      }
    },
    {
      description: "CPU usage in millicores for each namespace",
      unit: "m",
    },
  );

  OTelMeter().createObservableGauge(
    "kubernetes.stats.namespaces.memory",
    (observableResult) => {
      for (const [namespace, usage] of AggregateNamespaceUsage()) {
        if (usage.memory !== null) {
          observableResult.observe(usage.memory, { namespace });
        }
      }
    },
    {
      description: "Memory usage in bytes for each namespace",
      unit: "By",
    },
  );
}

/**
 * (Re-)arm the capture interval, e.g. after a configuration reload.
 */
export function StatsDataPodUsageReconfigure(config: Config): void {
  if (intervalHandle) {
    clearInterval(intervalHandle);
  }
  intervalHandle = setInterval(
    () => StatsDataPodUsageRunCapture(config),
    StatsIntervalMs(
      config.POD_RESOURCES_FETCH_FREQUENCY,
      "POD_RESOURCES_FETCH_FREQUENCY",
    ),
  );
}

/**
 * Run one pod resources capture. Guarded against overlap: a capture
 * triggered while the previous one is still running is skipped.
 */
export async function StatsDataPodUsageRunCapture(
  config: Config,
): Promise<void> {
  await executePodResourcesCapture(config);
}

async function executePodResourcesCapture(config: Config): Promise<void> {
  if (running) {
    logger.warn(
      "Pod resources capture skipped: previous capture still in progress",
    );
    return;
  }
  running = true;
  const span = OTelTracer().startSpan("StatsDataPodUsage-Loop");
  try {
    await PodResourcesCapture(config);
    captureVersion += 1;
  } catch (error) {
    logger.error(`Error capturing pod resources`, error, span);
  } finally {
    running = false;
    span.end();
  }
}

export async function PodResourcesGet(): Promise<PodResourceMeasurement[]> {
  return podResources;
}

export async function PodUsageStatsGet(): Promise<PodUsageStats[]> {
  return Array.from(podUsageStats.values());
}

/**
 * Entity tags of the two payloads produced by the pod resources capture.
 */
export function PodResourcesGetEtag(): string {
  return BuildEtag("pod-resources", `${instanceId}-${captureVersion}`);
}

export function PodUsageStatsGetEtag(): string {
  return BuildEtag("pod-usage", `${instanceId}-${captureVersion}`);
}

// Private Functions

async function PodResourcesCapture(config: Config): Promise<void> {
  const podsObj = JSON.parse(
    await kubernetesCommand(["get", "pods", "-A", "-o", "json"]),
  );

  if (!podsObj.items) return;

  // Get current usage via kubectl top pods
  const podUsageMap: Map<string, { cpu: string; memory: string }> = new Map();
  try {
    const topPodsStr = await kubernetesCommand([
      "top",
      "pods",
      "--all-namespaces",
      "--no-headers",
    ]);
    const lines = topPodsStr.trim().split("\n");
    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      if (parts.length >= 3) {
        const namespace = parts[0];
        const podName = parts[1];
        const cpu = parts[2];
        const memory = parts[3] || "0";
        podUsageMap.set(`${namespace}/${podName}`, { cpu, memory });
      }
    }
  } catch (error) {
    logger.error("Failed to get pod usage via kubectl top", error);
  }

  const timestamp = new Date();
  const newPodResources: PodResourceMeasurement[] = [];
  const currentPodKeys = new Set<string>();

  for (const pod of podsObj.items) {
    const podName = pod.metadata?.name;
    const namespace = pod.metadata?.namespace;
    const nodeName = pod.spec?.nodeName || "N/A";

    if (!podName || !namespace) continue;

    let cpuRequestMillicores: number | null = null;
    let cpuLimitMillicores: number | null = null;
    let memoryRequestKiB: number | null = null;
    let memoryLimitKiB: number | null = null;

    if (pod.spec?.containers) {
      for (const container of pod.spec.containers) {
        const req = container.resources?.requests;
        const lim = container.resources?.limits;

        if (req?.cpu) {
          const v = ParseCpuToMillicores(req.cpu);
          if (v !== null)
            cpuRequestMillicores = (cpuRequestMillicores ?? 0) + v;
        }
        if (req?.memory) {
          const v = ParseMemoryToKiB(req.memory);
          if (v !== null) memoryRequestKiB = (memoryRequestKiB ?? 0) + v;
        }
        if (lim?.cpu) {
          const v = ParseCpuToMillicores(lim.cpu);
          if (v !== null) cpuLimitMillicores = (cpuLimitMillicores ?? 0) + v;
        }
        if (lim?.memory) {
          const v = ParseMemoryToKiB(lim.memory);
          if (v !== null) memoryLimitKiB = (memoryLimitKiB ?? 0) + v;
        }
      }
    }

    const usage = podUsageMap.get(`${namespace}/${podName}`);
    const cpuUsage = usage?.cpu || null;
    const memoryUsage = usage?.memory || null;

    newPodResources.push(
      new PodResourceMeasurement({
        name: podName,
        namespace,
        node: nodeName,
        cpuRequest:
          cpuRequestMillicores !== null
            ? formatMillicores(cpuRequestMillicores)
            : null,
        cpuLimit:
          cpuLimitMillicores !== null
            ? formatMillicores(cpuLimitMillicores)
            : null,
        memoryRequest:
          memoryRequestKiB !== null ? formatKiB(memoryRequestKiB) : null,
        memoryLimit: memoryLimitKiB !== null ? formatKiB(memoryLimitKiB) : null,
        cpuUsage,
        memoryUsage,
        timestamp,
      }),
    );

    // Update min/max/latest stats
    const podKey = `${namespace}/${podName}`;
    currentPodKeys.add(podKey);

    const cpuMillicores =
      cpuUsage !== null ? ParseCpuToMillicores(cpuUsage) : null;
    const memKiB = memoryUsage !== null ? ParseMemoryToKiB(memoryUsage) : null;

    const existing = podUsageStats.get(podKey);
    if (existing) {
      existing.node = nodeName;
      existing.updatedAt = timestamp;
      if (cpuMillicores !== null) {
        existing.cpuLatest = cpuMillicores;
        existing.cpuMin =
          existing.cpuMin === null
            ? cpuMillicores
            : Math.min(existing.cpuMin, cpuMillicores);
        existing.cpuMax =
          existing.cpuMax === null
            ? cpuMillicores
            : Math.max(existing.cpuMax, cpuMillicores);
      }
      if (memKiB !== null) {
        existing.memoryLatest = memKiB;
        existing.memoryMin =
          existing.memoryMin === null
            ? memKiB
            : Math.min(existing.memoryMin, memKiB);
        existing.memoryMax =
          existing.memoryMax === null
            ? memKiB
            : Math.max(existing.memoryMax, memKiB);
      }
    } else {
      podUsageStats.set(
        podKey,
        new PodUsageStats({
          name: podName,
          namespace,
          node: nodeName,
          cpuMin: cpuMillicores,
          cpuMax: cpuMillicores,
          cpuLatest: cpuMillicores,
          memoryMin: memKiB,
          memoryMax: memKiB,
          memoryLatest: memKiB,
          updatedAt: timestamp,
        }),
      );
    }
  }

  // Remove pods that are no longer present
  for (const key of Array.from(podUsageStats.keys())) {
    if (!currentPodKeys.has(key)) {
      podUsageStats.delete(key);
    }
  }

  podResources = newPodResources;

  // Persist to JSON file
  await persistPodUsageStats(config);
}

async function loadPodUsageStats(
  filePath: string,
): Promise<Map<string, PodUsageStats>> {
  const map = new Map<string, PodUsageStats>();
  try {
    if (await fse.pathExists(filePath)) {
      const raw = await fse.readJson(filePath);
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        logger.warn(
          `Pod usage stats file has unexpected format, starting fresh: ${filePath}`,
        );
        return map;
      }
      const data: Record<string, any> = raw;
      for (const [key, v] of Object.entries(data)) {
        if (!v || typeof v !== "object" || !v.name || !v.namespace) {
          logger.warn(`Skipping corrupted pod entry: ${key}`);
          continue;
        }
        map.set(
          key,
          new PodUsageStats({
            name: v.name,
            namespace: v.namespace,
            node: v.node,
            cpuMin: v.cpu?.minRaw ?? null,
            cpuMax: v.cpu?.maxRaw ?? null,
            cpuLatest: v.cpu?.latestRaw ?? null,
            memoryMin: v.memory?.minRaw ?? null,
            memoryMax: v.memory?.maxRaw ?? null,
            memoryLatest: v.memory?.latestRaw ?? null,
            updatedAt: v.updatedAt ? new Date(v.updatedAt) : new Date(),
          }),
        );
      }
      logger.info(`Loaded ${map.size} pod usage stats from ${filePath}`);
    }
  } catch (error) {
    logger.error("Failed to load pod usage stats from file", error);
  }
  return map;
}

async function persistPodUsageStats(config: Config): Promise<void> {
  try {
    const filePath = path.join(config.DATA_DIR, POD_USAGE_STATS_FILE);
    const data: Record<string, any> = {};
    podUsageStats.forEach((v, k) => {
      data[k] = {
        name: v.name,
        namespace: v.namespace,
        node: v.node,
        cpu: {
          min: v.cpuMin !== null ? formatMillicores(v.cpuMin) : null,
          max: v.cpuMax !== null ? formatMillicores(v.cpuMax) : null,
          latest: v.cpuLatest !== null ? formatMillicores(v.cpuLatest) : null,
          minRaw: v.cpuMin,
          maxRaw: v.cpuMax,
          latestRaw: v.cpuLatest,
        },
        memory: {
          min: v.memoryMin !== null ? formatKiB(v.memoryMin) : null,
          max: v.memoryMax !== null ? formatKiB(v.memoryMax) : null,
          latest: v.memoryLatest !== null ? formatKiB(v.memoryLatest) : null,
          minRaw: v.memoryMin,
          maxRaw: v.memoryMax,
          latestRaw: v.memoryLatest,
        },
        updatedAt: v.updatedAt,
      };
    });
    await fse.writeJson(filePath, data, { spaces: 2 });
  } catch (error) {
    logger.error("Failed to persist pod usage stats", error);
  }
}

type NamespaceUsage = {
  cpu: number | null;
  memory: number | null;
};

function AggregateNamespaceUsage(): Map<string, NamespaceUsage> {
  const usage = new Map<string, NamespaceUsage>();
  for (const pod of podResources) {
    const entry = usage.get(pod.namespace) ?? { cpu: null, memory: null };
    const cpu =
      pod.cpuUsage !== null ? ParseCpuToMillicores(pod.cpuUsage) : null;
    if (cpu !== null && Number.isFinite(cpu)) {
      entry.cpu = (entry.cpu ?? 0) + cpu;
    }
    const memoryKiB =
      pod.memoryUsage !== null ? ParseMemoryToKiB(pod.memoryUsage) : null;
    if (memoryKiB !== null && Number.isFinite(memoryKiB)) {
      entry.memory = (entry.memory ?? 0) + memoryKiB * 1024;
    }
    usage.set(pod.namespace, entry);
  }
  return usage;
}

export function ParseCpuToMillicores(val: string): number | null {
  if (!val) return null;
  if (val.endsWith("m")) return parseFloat(val);
  const n = parseFloat(val);
  return isNaN(n) ? null : n * 1000;
}

export function ParseMemoryToKiB(val: string): number | null {
  if (!val) return null;
  if (val.endsWith("Ki")) return parseFloat(val);
  if (val.endsWith("Mi")) return parseFloat(val) * 1024;
  if (val.endsWith("Gi")) return parseFloat(val) * 1024 * 1024;
  if (val.endsWith("Ti")) return parseFloat(val) * 1024 * 1024 * 1024;
  if (val.endsWith("k") || val.endsWith("K")) return parseFloat(val);
  if (val.endsWith("M")) return parseFloat(val) * 1000;
  if (val.endsWith("G")) return parseFloat(val) * 1000 * 1000;
  const n = parseFloat(val);
  return isNaN(n) ? null : n / 1024;
}

function formatMillicores(m: number): string {
  if (m >= 1000) return `${(m / 1000).toFixed(2)}`;
  return `${Math.round(m)}m`;
}

function formatKiB(kib: number): string {
  if (kib >= 1024 * 1024) return `${(kib / (1024 * 1024)).toFixed(2)}Gi`;
  if (kib >= 1024) return `${(kib / 1024).toFixed(2)}Mi`;
  return `${Math.round(kib)}Ki`;
}

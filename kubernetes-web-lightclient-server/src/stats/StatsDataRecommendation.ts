import {
  LLMClient,
  LLMMessage,
  NotificationsClient,
} from "@devopsplaybook.io/common-utils";
import type { Span } from "@opentelemetry/sdk-trace";
import * as fse from "fs-extra";
import * as cron from "node-cron";
import * as path from "path";
import { Config } from "../Config";
import { PodResourceMeasurement } from "../model/PodResourceMeasurement";
import { StatsNodeMesurement } from "../model/StatsNodeMesurement";
import { OTelLogger, OTelTracer } from "../OTelContext";
import { NormalizeError } from "../ErrorHandling";
import { PodResourcesGet, StatsDataGet, kubernetesCommand } from "./StatsData";
import {
  ParseCpuToMillicores,
  ParseMemoryToKiB,
} from "./StatsDataPodUsage";

const logger = OTelLogger().createModuleLogger("StatsDataRecommendation");
const RECOMMENDATION_FILE = "llm-recommendation.json";

let config: Config;
let llmClient: LLMClient | null = null;
let notificationsClient: NotificationsClient | null = null;
let recommendationFilePath = "";
let cachedRecommendation: RecommendationResult | null = null;
let generationPromise: Promise<void> | null = null;
let cronTask: ReturnType<typeof cron.schedule> | null = null;

export interface RecommendationResult {
  generatedAt: string;
  analysis: string;
  recommendations: string;
}

export interface PodStatusInfo {
  status: string;
  restarts: number;
}

export async function StatsDataRecommendationInit(
  context: Span,
  configIn: Config,
): Promise<void> {
  const span = OTelTracer().startSpan("StatsDataRecommendationInit", context);
  config = configIn;
  recommendationFilePath = path.join(config.DATA_DIR, RECOMMENDATION_FILE);

  try {
    if (await fse.pathExists(recommendationFilePath)) {
      cachedRecommendation = await fse.readJson(recommendationFilePath);
      logger.info(`Loaded cached recommendation from ${recommendationFilePath}`);
    }
  } catch (error) {
    logger.error("Failed to load cached recommendation", error, span);
  }

  // The initial generation is deferred until after the first stats capture
  // (see StatsDataRecommendationStartInitialGeneration), so a cold start
  // does not send an empty stats snapshot to the LLM.
  ApplyRecommendationConfig({ startInitialGeneration: false });
  span.end();
}

/**
 * Apply the current configuration: recreate the LLM/notification clients and
 * re-arm the cron schedule. Called on startup and whenever the config file is
 * reloaded, so LLM settings apply without a restart.
 */
function ApplyRecommendationConfig(options: {
  startInitialGeneration: boolean;
}): void {
  recommendationFilePath = path.join(config.DATA_DIR, RECOMMENDATION_FILE);

  llmClient = new LLMClient({
    apiKey: config.LLM_API_KEY,
    apiUrl: config.LLM_API_URL,
    model: config.LLM_MODEL,
    timeoutMs: config.LLM_REQUEST_TIMEOUT_MS,
    logger,
  });
  notificationsClient = new NotificationsClient({
    apiEndpoint: config.NOTIFICATIONS_API,
    apiToken: config.NOTIFICATIONS_TOKEN,
    logger,
  });

  if (cronTask) {
    cronTask.stop();
    cronTask.destroy();
    cronTask = null;
  }

  if (!RecommendationIsEnabled()) {
    logger.info("LLM recommendations disabled");
    return;
  }

  if (cron.validate(config.LLM_RECOMMENDATIONS_CRON)) {
    logger.info(
      `Scheduling LLM recommendations: ${config.LLM_RECOMMENDATIONS_CRON}`,
    );
    cronTask = cron.schedule(config.LLM_RECOMMENDATIONS_CRON, () => {
      RecommendationGenerate().catch((err) =>
        logger.error(`Failed to generate scheduled recommendation: ${err.message}`),
      );
    });
  } else {
    logger.warn(
      `Invalid LLM_RECOMMENDATIONS_CRON: ${config.LLM_RECOMMENDATIONS_CRON}`,
    );
  }

  if (options.startInitialGeneration) {
    StatsDataRecommendationStartInitialGeneration();
  }
}

/**
 * Re-apply recommendation settings after a configuration reload: recreates
 * the clients, destroys the old cron task and schedules a new one.
 */
export function StatsDataRecommendationReconfigure(configIn: Config): void {
  config = configIn;
  ApplyRecommendationConfig({ startInitialGeneration: true });
}

/**
 * Trigger the startup generation once, unless recommendations are disabled
 * or a cached recommendation already exists.
 */
export function StatsDataRecommendationStartInitialGeneration(): void {
  if (!RecommendationIsEnabled() || cachedRecommendation) {
    return;
  }
  logger.info("No cached recommendation found, triggering initial generation");
  RecommendationGenerate().catch((err) =>
    logger.error(`Failed to generate initial recommendation: ${err.message}`),
  );
}

/**
 * The feature is enabled when turned on in the configuration and the
 * LLM client is fully configured (API key, URL and model).
 */
export function RecommendationIsEnabled(): boolean {
  return !!config?.LLM_RECOMMENDATIONS_ENABLED && !!llmClient?.isEnabled();
}

export async function RecommendationGetCached(): Promise<RecommendationResult | null> {
  return cachedRecommendation;
}

/**
 * Whether a recommendation generation is currently in flight. The route uses
 * this to reject overlapping regenerate requests; startup, cron and route
 * triggers all share the same single-flight generation.
 */
export function RecommendationIsGenerating(): boolean {
  return generationPromise !== null;
}

export async function RecommendationGenerate(): Promise<void> {
  if (generationPromise) {
    logger.info("Recommendation generation already in progress - joining it");
    return generationPromise;
  }
  generationPromise = ExecuteRecommendationGeneration().finally(() => {
    generationPromise = null;
  });
  return generationPromise;
}

async function ExecuteRecommendationGeneration(): Promise<void> {
  const span = OTelTracer().startSpan("RecommendationGenerate");
  try {
    if (!RecommendationIsEnabled() || !llmClient) {
      logger.warn("Cannot generate recommendation: LLM recommendations are not enabled");
      return;
    }

    logger.info("Collecting cluster stats for LLM recommendation", span);

    const nodeStats = GetLatestNodeStats(await StatsDataGet());
    const podResources = await PodResourcesGet();
    const podStatuses = await GetPodStatuses();

    const summary = BuildRecommendationSummary(
      nodeStats,
      podResources,
      podStatuses,
      {
        includePodNames: config.LLM_RECOMMENDATION_INCLUDE_POD_NAMES === true,
        topN: Number(config.LLM_RECOMMENDATION_TOP_N),
        maxChars: Number(config.LLM_RECOMMENDATION_MAX_SUMMARY_CHARS),
      },
    );

    const messages: LLMMessage[] = [
      {
        role: "system",
        content:
          "You are an experienced Kubernetes administrator. Analyze the provided " +
          "cluster statistics and give a concise assessment of the cluster health " +
          "and resource usage, with actionable advice. Answer in Markdown with " +
          "exactly two sections: '## Analysis' and '## Recommendations'.",
      },
      {
        role: "user",
        content: `Cluster stats summary (generated at ${new Date().toISOString()}):\n\n${summary}`,
      },
    ];

    let analysis = "";
    let recommendations = "";
    let generationSucceeded = false;
    try {
      const llmResponse = await llmClient.request(messages);
      if (!llmResponse.content || llmResponse.content.trim().length < 20) {
        logger.warn("LLM returned empty or very short response");
      } else {
        const parsed = ParseRecommendationResponse(llmResponse.content);
        analysis = parsed.analysis;
        recommendations = parsed.recommendations;
        generationSucceeded = true;
      }
    } catch (error) {
      logger.error(`LLM API call failed: ${NormalizeError(error).message}`, error, span);
    }

    // Only a successful, non-empty generation replaces the cached
    // recommendation; failures keep the previous (valid) one in place.
    if (!generationSucceeded) {
      logger.warn(
        "Recommendation generation failed - keeping the previous cached recommendation",
      );
      return;
    }

    cachedRecommendation = {
      generatedAt: new Date().toISOString(),
      analysis,
      recommendations,
    };
    await fse.ensureDir(path.dirname(recommendationFilePath));
    await fse.writeJson(recommendationFilePath, cachedRecommendation, {
      spaces: 2,
    });
    logger.info("LLM recommendation generated and cached successfully", span);

    try {
      await NotificationSendRecommendation(cachedRecommendation);
    } catch (error) {
      logger.error(
        `Failed to send recommendation notification: ${NormalizeError(error).message}`,
        error,
        span,
      );
    }
  } catch (error) {
    logger.error(`Failed to generate recommendation: ${NormalizeError(error).message}`, error, span);
  } finally {
    span.end();
  }
}

// ── Pure helpers (exported for testing) ───────────────────────────────────────

export interface RecommendationSummaryOptions {
  includePodNames: boolean;
  topN: number;
  maxChars: number;
}

const DEFAULT_TOP_N = 20;
const DEFAULT_MAX_SUMMARY_CHARS = 12000;
const SUMMARY_TRUNCATION_MARKER = "\n[summary truncated]";

function NormalizeSummaryOptions(
  options?: Partial<RecommendationSummaryOptions>,
): RecommendationSummaryOptions {
  const rawTopN = options?.topN;
  const topN =
    typeof rawTopN === "number" && Number.isFinite(rawTopN)
      ? Math.max(1, Math.floor(rawTopN))
      : DEFAULT_TOP_N;
  const rawMaxChars = options?.maxChars;
  const maxChars =
    typeof rawMaxChars === "number" && Number.isFinite(rawMaxChars)
      ? Math.max(1000, Math.floor(rawMaxChars))
      : DEFAULT_MAX_SUMMARY_CHARS;
  return { includePodNames: options?.includePodNames === true, topN, maxChars };
}

function FormatCpuMillicores(millicores: number | null): string | null {
  if (millicores === null || !Number.isFinite(millicores)) {
    return null;
  }
  if (millicores >= 1000) {
    return `${(millicores / 1000).toFixed(2)}`;
  }
  return `${Math.round(millicores)}m`;
}

function FormatMemoryKiB(kib: number | null): string | null {
  if (kib === null || !Number.isFinite(kib)) {
    return null;
  }
  if (kib >= 1024 * 1024) {
    return `${(kib / (1024 * 1024)).toFixed(2)}Gi`;
  }
  if (kib >= 1024) {
    return `${(kib / 1024).toFixed(2)}Mi`;
  }
  return `${Math.round(kib)}Ki`;
}

function CpuMillicores(value: string | null): number | null {
  return value ? ParseCpuToMillicores(value) : null;
}

function MemoryKiB(value: string | null): number | null {
  return value ? ParseMemoryToKiB(value) : null;
}

/**
 * Build an aggregated, capped text summary of the cluster for the LLM prompt.
 *
 * The whole inventory is never serialized: only the totals, the top-N nodes,
 * the top-N namespaces (aggregated) and the top-N pod "offenders" are sent.
 * Pod names are replaced by a rank label unless `includePodNames` is set, and
 * the final string is truncated to `maxChars`.
 */
export function BuildRecommendationSummary(
  nodeStats: StatsNodeMesurement[],
  podResources: PodResourceMeasurement[],
  podStatuses: Map<string, PodStatusInfo>,
  options?: Partial<RecommendationSummaryOptions>,
): string {
  const { includePodNames, topN, maxChars } = NormalizeSummaryOptions(options);
  const lines: string[] = [];

  const namespaces = new Set(podResources.map((pod) => pod.namespace));
  lines.push(
    `Nodes: ${nodeStats.length}, Pods: ${podResources.length}, Namespaces: ${namespaces.size}`,
  );

  // Nodes: at most topN, highest CPU then memory first.
  const rankedNodes = [...nodeStats]
    .sort(
      (a, b) =>
        (b.cpuUsage ?? -1) - (a.cpuUsage ?? -1) ||
        (b.memoryUsage ?? -1) - (a.memoryUsage ?? -1),
    )
    .slice(0, topN);
  lines.push("Nodes (node, cpu %, memory %, pods):");
  for (const node of rankedNodes) {
    const parts = [`node=${node.node}`];
    if (node.cpuUsage !== null) parts.push(`cpu=${node.cpuUsage.toFixed(1)}%`);
    if (node.memoryUsage !== null) {
      parts.push(`mem=${node.memoryUsage.toFixed(1)}%`);
    }
    parts.push(`pods=${node.pods}`);
    if (node.podRestarts !== null && node.podRestarts !== undefined) {
      parts.push(`podRestarts=${node.podRestarts}`);
    }
    lines.push(parts.join(" "));
  }

  // Namespaces: aggregated pod count, restart sum and summed usage.
  interface NamespaceAgg {
    pods: number;
    restarts: number;
    cpuMillicores: number;
    memoryKiB: number;
    hasCpu: boolean;
    hasMemory: boolean;
  }
  const namespaceAggs = new Map<string, NamespaceAgg>();
  for (const pod of podResources) {
    const agg =
      namespaceAggs.get(pod.namespace) ??
      {
        pods: 0,
        restarts: 0,
        cpuMillicores: 0,
        memoryKiB: 0,
        hasCpu: false,
        hasMemory: false,
      };
    agg.pods += 1;
    const status = podStatuses.get(`${pod.namespace}/${pod.name}`);
    if (status) {
      agg.restarts += status.restarts;
    }
    const cpu = CpuMillicores(pod.cpuUsage);
    if (cpu !== null && Number.isFinite(cpu)) {
      agg.cpuMillicores += cpu;
      agg.hasCpu = true;
    }
    const memory = MemoryKiB(pod.memoryUsage);
    if (memory !== null && Number.isFinite(memory)) {
      agg.memoryKiB += memory;
      agg.hasMemory = true;
    }
    namespaceAggs.set(pod.namespace, agg);
  }
  const rankedNamespaces = [...namespaceAggs.entries()]
    .sort(
      ([nameA, a], [nameB, b]) =>
        b.cpuMillicores - a.cpuMillicores ||
        b.restarts - a.restarts ||
        nameA.localeCompare(nameB),
    )
    .slice(0, topN);
  lines.push(
    "Namespace totals (namespace, pods, restarts, cpu usage, memory usage):",
  );
  for (const [namespace, agg] of rankedNamespaces) {
    const parts = [
      `ns=${namespace}`,
      `pods=${agg.pods}`,
      `restarts=${agg.restarts}`,
    ];
    const cpu = agg.hasCpu
      ? FormatCpuMillicores(agg.cpuMillicores)
      : null;
    if (cpu !== null) parts.push(`cpuUse=${cpu}`);
    const memory = agg.hasMemory
      ? FormatMemoryKiB(agg.memoryKiB)
      : null;
    if (memory !== null) parts.push(`memUse=${memory}`);
    lines.push(parts.join(" "));
  }

  // Pod offenders: most restarts, then memory, then CPU; names are hidden by
  // default and replaced by a rank label.
  interface PodOffender {
    pod: PodResourceMeasurement;
    status: string | null;
    restarts: number;
    cpuMillicores: number | null;
    memoryKiB: number | null;
  }
  const offenders: PodOffender[] = podResources.map((pod) => {
    const status = podStatuses.get(`${pod.namespace}/${pod.name}`);
    return {
      pod,
      status: status?.status ?? null,
      restarts: status?.restarts ?? 0,
      cpuMillicores: CpuMillicores(pod.cpuUsage),
      memoryKiB: MemoryKiB(pod.memoryUsage),
    };
  });
  offenders.sort(
    (a, b) =>
      b.restarts - a.restarts ||
      (b.memoryKiB ?? -1) - (a.memoryKiB ?? -1) ||
      (b.cpuMillicores ?? -1) - (a.cpuMillicores ?? -1),
  );
  lines.push(
    "Top pods (rank, namespace, status, restarts, cpu use, memory use):",
  );
  offenders.slice(0, topN).forEach((offender, index) => {
    const parts = [`pod=#${index + 1}`, `ns=${offender.pod.namespace}`];
    if (includePodNames) {
      parts.push(`name=${offender.pod.name}`);
    }
    if (offender.status) {
      parts.push(`status=${offender.status}`);
    }
    parts.push(`restarts=${offender.restarts}`);
    const cpu = FormatCpuMillicores(offender.cpuMillicores);
    if (cpu !== null) parts.push(`cpuUse=${cpu}`);
    const memory = FormatMemoryKiB(offender.memoryKiB);
    if (memory !== null) parts.push(`memUse=${memory}`);
    lines.push(parts.join(" "));
  });

  const summary = lines.join("\n");
  if (summary.length <= maxChars) {
    return summary;
  }
  const budget = Math.max(0, maxChars - SUMMARY_TRUNCATION_MARKER.length);
  return summary.slice(0, budget) + SUMMARY_TRUNCATION_MARKER;
}

/**
 * Split an LLM response into its analysis and recommendations sections.
 * Sections are sliced between their headers so multi-line content is kept.
 * Falls back to the full content as analysis when sections are not found.
 */
export function ParseRecommendationResponse(content: string): {
  analysis: string;
  recommendations: string;
} {
  const analysisHeader = /^## Analysis[ \t]*$/m.exec(content);
  const recommendationsHeader = /^## Recommendations[ \t]*$/m.exec(content);

  let analysis = "";
  if (analysisHeader) {
    const start = analysisHeader.index + analysisHeader[0].length;
    const end =
      recommendationsHeader && recommendationsHeader.index > start
        ? recommendationsHeader.index
        : content.length;
    analysis = content.slice(start, end).trim();
  }

  let recommendations = "";
  if (recommendationsHeader) {
    recommendations = content
      .slice(recommendationsHeader.index + recommendationsHeader[0].length)
      .trim();
  }

  if (!analysis && !recommendations) {
    analysis = content.trim();
  }
  return { analysis, recommendations };
}

/**
 * Build the notification source (service name) for this instance.
 * The application title is normalized (lowercased, non-alphanumeric
 * characters collapsed to dashes) and appended as suffix so multiple
 * instances can be told apart. When no title is set, the plain
 * service name is used.
 */
export function BuildNotificationSource(applicationTitle?: string): string {
  const serviceName = "kubernetes-web-lightclient";
  const normalized = (applicationTitle ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized ? `${serviceName}-${normalized}` : serviceName;
}

/**
 * Keep only the most recent measurement of each node.
 */
export function GetLatestNodeStats(
  stats: StatsNodeMesurement[],
): StatsNodeMesurement[] {
  const latestByNode = new Map<string, StatsNodeMesurement>();
  for (const stat of stats) {
    const existing = latestByNode.get(stat.node);
    if (!existing || new Date(stat.timestamp) > new Date(existing.timestamp)) {
      latestByNode.set(stat.node, stat);
    }
  }
  return Array.from(latestByNode.values());
}

// ── Private helpers ───────────────────────────────────────────────────────────

async function GetPodStatuses(): Promise<Map<string, PodStatusInfo>> {
  const podStatuses = new Map<string, PodStatusInfo>();
  try {
    const podsObj = JSON.parse(
      await kubernetesCommand(["get", "pods", "-A", "-o", "json"]),
    );
    for (const pod of podsObj.items || []) {
      const namespace = pod.metadata?.namespace;
      const name = pod.metadata?.name;
      if (!namespace || !name) continue;
      const restarts = (pod.status?.containerStatuses || []).reduce(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (sum: number, cs: any) => sum + (cs.restartCount || 0),
        0,
      );
      podStatuses.set(`${namespace}/${name}`, {
        status: pod.status?.phase || "Unknown",
        restarts,
      });
    }
  } catch (error) {
    logger.error(`Failed to get pod statuses: ${NormalizeError(error).message}`, error);
  }
  return podStatuses;
}

async function NotificationSendRecommendation(
  recommendation: RecommendationResult,
): Promise<void> {
  if (!notificationsClient || !notificationsClient.isEnabled()) {
    return;
  }
  const title = "Kubernetes LLM Recommendation generated";
  const body = `## Analysis\n${recommendation.analysis}\n\n## Recommendations\n${recommendation.recommendations}`;
  const response = await notificationsClient.info(
    title,
    body,
    BuildNotificationSource(config?.APPLICATION_TITLE),
  );
  if (response) {
    logger.info("LLM recommendation notification sent successfully");
  }
}

<template>
  <div id="stats-page">
    <h3>Metrics</h3>
    <AccessDeniedPanel
      v-if="accessError"
      :scope="accessError.scope || ''"
      :title="accessError.title"
      :message="accessError.message"
      :show-settings-link="currentUserStore.isAdmin"
      v-on:retry="retryAccess()"
    />
    <template v-if="!accessError">
    <div id="stats-layout">
      <apexchart
        :key="themeMode"
        width="100%"
        type="line"
        :options="cpuChartOptions"
        :series="cpuChartSeries"
      />
      <apexchart
        :key="themeMode"
        width="100%"
        type="line"
        :options="memoryChartOptions"
        :series="memoryChartSeries"
      />
      <apexchart
        :key="themeMode"
        width="100%"
        type="line"
        :options="podsChartOptions"
        :series="podsChartSeries"
      />
    </div>
    <div v-if="recommendationEnabled" id="stats-recommendation">
      <div class="recommendation-header">
        <h3>
          <i class="bi bi-robot"></i> LLM Recommendation
        </h3>
        <button
          class="outline rec-refresh"
          type="button"
          @click="refreshRecommendation"
        >
          <i class="bi bi-arrow-clockwise"></i>
          Refresh
        </button>
        <button
          v-if="canRegenerate"
          class="outline rec-regenerate"
          type="button"
          :disabled="regenerating"
          @click="regenerateRecommendation"
        >
          <i class="bi bi-arrow-repeat"></i>
          {{ regenerating ? "Generating..." : "Re-generate" }}
        </button>
      </div>
      <div v-if="recommendation">
        <div v-if="recommendation.analysis" class="rec-section">
          <h6>Analysis</h6>
          <div
            class="rec-content"
            v-html="renderMarkdown(recommendation.analysis)"
          ></div>
        </div>
        <div v-if="recommendation.recommendations" class="rec-section">
          <h6>Recommendations</h6>
          <div
            class="rec-content"
            v-html="renderMarkdown(recommendation.recommendations)"
          ></div>
        </div>
        <small v-if="recommendation.generatedAt" class="rec-generated-at">
          Generated on {{ formatTimestamp(recommendation.generatedAt) }}
        </small>
      </div>
      <div v-else>
        <em>No recommendation yet. Click Re-generate to create one.</em>
      </div>
    </div>
    <h3>Requests/Limits/Usage</h3>
    <div class="table-scroll">
      <h6>By Pods</h6>
      <table class="striped">
        <thead>
          <tr>
            <th>Pod / Namespace / Node</th>
            <th>CPU</th>
            <th>Memory</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="pod in mergedPodRows"
            :key="`${pod.namespace}-${pod.name}`"
          >
            <td>
              <div>{{ pod.name }}</div>
              <div class="cell-sub">
                {{ pod.namespace }} &middot; {{ pod.node }}
              </div>
            </td>
            <td>
              <div>{{ pod.cpuRequest || "-" }} / {{ pod.cpuLimit || "-" }}</div>
              <div class="cell-sub">
                <span class="usage-range">
                  <span class="range-bound">{{ pod.cpuMin }}</span>
                  <span class="range-sep"> &lt; </span>
                  <span class="range-latest">{{ pod.cpuLatest }}</span>
                  <span class="range-sep"> &lt; </span>
                  <span class="range-bound">{{ pod.cpuMax }}</span>
                </span>
              </div>
            </td>
            <td>
              <div>
                {{ pod.memoryRequest || "-" }} / {{ pod.memoryLimit || "-" }}
              </div>
              <div class="cell-sub">
                <span class="usage-range">
                  <span class="range-bound">{{ pod.memMin }}</span>
                  <span class="range-sep"> &lt; </span>
                  <span class="range-latest">{{ pod.memLatest }}</span>
                  <span class="range-sep"> &lt; </span>
                  <span class="range-bound">{{ pod.memMax }}</span>
                </span>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="table-scroll">
      <h6>By Namespace</h6>
      <table class="striped">
        <thead>
          <tr>
            <th>Namespace</th>
            <th>CPU</th>
            <th>Memory</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in namespaceAggregates" :key="row.namespace">
            <td>{{ row.namespace }}</td>
            <td>
              <div>{{ row.cpuRequest }} / {{ row.cpuLimit }}</div>
              <div class="cell-sub">{{ row.cpuUsage }}</div>
            </td>
            <td>
              <div>{{ row.memoryRequest }} / {{ row.memoryLimit }}</div>
              <div class="cell-sub">{{ row.memoryUsage }}</div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="table-scroll">
      <h6>By Node</h6>
      <table class="striped">
        <thead>
          <tr>
            <th>Node</th>
            <th>CPU</th>
            <th>Memory</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in nodeAggregates" :key="row.node">
            <td>{{ row.node }}</td>
            <td>
              <div>{{ row.cpuRequest }} / {{ row.cpuLimit }}</div>
              <div class="cell-sub">{{ row.cpuUsage }}</div>
            </td>
            <td>
              <div>{{ row.memoryRequest }} / {{ row.memoryLimit }}</div>
              <div class="cell-sub">{{ row.memoryUsage }}</div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    </template>
  </div>
</template>

<script>
import { RefreshIntervalService } from "~~/services/RefreshIntervalService";
import { handleError } from "~~/services/EventBus";
import AccessDeniedPanel from "~~/components/AccessDeniedPanel.vue";
import { permissionDenialForError } from "~~/services/PermissionErrors";
import { CurrentUserStore } from "~~/stores/CurrentUserStore";
import {
  BuildStatsFingerprint,
  POD_RESOURCES_REFRESH_INTERVAL_MS,
  RECOMMENDATION_POLL_INTERVAL_MS,
  RECOMMENDATION_POLL_MAX_ATTEMPTS,
  StatsApi,
} from "~~/services/StatsApi";
import { renderSafeMarkdown } from "~~/services/MarkdownService";
import VueApexCharts from "vue3-apexcharts";
import { buildLineChartOptions } from "~~/services/ChartOptions";

export default {
  components: {
    apexchart: VueApexCharts,
    AccessDeniedPanel,
  },
  data() {
    return {
      stats: [],
      podResources: [],
      podUsageStats: [],
      podResourcesTimestamp: null,
      recommendationEnabled: false,
      recommendation: null,
      regenerating: false,
      disposed: false,
      refreshIntervalId: null,
      podResourcesIntervalId: null,
      refreshIntervalValue: RefreshIntervalService.get(),
      themeMode: "light",
      statsEtag: null,
      podResourcesEtag: null,
      podUsageEtag: null,
      recommendationEtag: null,
      statsFingerprint: "",
      cpuChartSeries: [],
      memoryChartSeries: [],
      podsChartSeries: [],
      accessError: null,
      currentUserStore: CurrentUserStore(),
    };
  },
  computed: {
    canRegenerate() {
      return this.currentUserStore.hasAdminScope;
    },
    cpuChartOptions() {
      return buildLineChartOptions({
        id: "cpu-line",
        title: "CPU Usage (%)",
        themeMode: this.themeMode,
        yMin: 0,
        yMax: 100,
      });
    },
    memoryChartOptions() {
      return buildLineChartOptions({
        id: "memory-line",
        title: "Memory Usage (%)",
        themeMode: this.themeMode,
        yMin: 0,
        yMax: 100,
      });
    },
    podsChartOptions() {
      return buildLineChartOptions({
        id: "pods-line",
        title: "Pods per Node",
        themeMode: this.themeMode,
        yMin: 0,
      });
    },
    sortedPodResources() {
      return [...this.podResources].sort((a, b) => {
        if (a.namespace !== b.namespace) {
          return a.namespace.localeCompare(b.namespace);
        }
        return a.name.localeCompare(b.name);
      });
    },
    sortedPodUsageStats() {
      return [...this.podUsageStats].sort((a, b) => {
        if (a.namespace !== b.namespace) {
          return a.namespace.localeCompare(b.namespace);
        }
        return a.name.localeCompare(b.name);
      });
    },
    mergedPodRows() {
      const usageMap = new Map();
      for (const u of this.podUsageStats) {
        usageMap.set(`${u.namespace}/${u.name}`, u);
      }
      // Start from podResources as the base (has req/limit), union with usage-only pods
      const rows = [];
      const seen = new Set();
      for (const r of this.sortedPodResources) {
        const key = `${r.namespace}/${r.name}`;
        seen.add(key);
        const u = usageMap.get(key);
        rows.push({
          namespace: r.namespace,
          name: r.name,
          node: r.node,
          cpuRequest: r.cpuRequest,
          cpuLimit: r.cpuLimit,
          memoryRequest: r.memoryRequest,
          memoryLimit: r.memoryLimit,
          cpuMin: u ? this.formatCpuRaw(u.cpuMin) : "-",
          cpuLatest: u ? this.formatCpuRaw(u.cpuLatest) : "-",
          cpuMax: u ? this.formatCpuRaw(u.cpuMax) : "-",
          memMin: u ? this.formatMemRaw(u.memoryMin) : "-",
          memLatest: u ? this.formatMemRaw(u.memoryLatest) : "-",
          memMax: u ? this.formatMemRaw(u.memoryMax) : "-",
        });
      }
      // Add pods only in usageStats but not in podResources
      for (const u of this.sortedPodUsageStats) {
        const key = `${u.namespace}/${u.name}`;
        if (!seen.has(key)) {
          rows.push({
            namespace: u.namespace,
            name: u.name,
            node: u.node,
            cpuRequest: null,
            cpuLimit: null,
            memoryRequest: null,
            memoryLimit: null,
            cpuMin: this.formatCpuRaw(u.cpuMin),
            cpuLatest: this.formatCpuRaw(u.cpuLatest),
            cpuMax: this.formatCpuRaw(u.cpuMax),
            memMin: this.formatMemRaw(u.memoryMin),
            memLatest: this.formatMemRaw(u.memoryLatest),
            memMax: this.formatMemRaw(u.memoryMax),
          });
        }
      }
      return rows;
    },
    namespaceAggregates() {
      return this._buildAggregates("namespace");
    },
    nodeAggregates() {
      return this._buildAggregates("node");
    },
  },
  async created() {
    this.themeMode =
      document.documentElement.getAttribute("data-theme") === "dark"
        ? "dark"
        : "light";
    if (!(await AuthenticationStore().ensureAuthenticated())) {
      useRouter().push({
        path: "/settings",
        query: { tab: "profile", return: useRoute().fullPath },
      });
      return;
    }
    CurrentUserStore().ensureLoaded();
    this.refreshStats();
    this.refreshPodResources();
    this.refreshPodUsageStats();
    this.refreshRecommendation();
    this.refreshIntervalValue = RefreshIntervalService.get();
  },
  mounted() {
    this.themeObserver = new MutationObserver(() => {
      this.themeMode =
        document.documentElement.getAttribute("data-theme") === "dark"
          ? "dark"
          : "light";
    });
    this.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    this.startPolling();
  },
  beforeUnmount() {
    this.disposed = true;
    if (this.themeObserver) {
      this.themeObserver.disconnect();
    }
    this.stopPolling();
  },
  methods: {
    handleAccessError(error) {
      const denial = permissionDenialForError(error);
      if (!denial) {
        return false;
      }
      this.accessError = denial;
      this.stopPolling();
      return true;
    },
    async retryAccess() {
      this.accessError = null;
      await CurrentUserStore().ensureLoaded(true);
      this.refreshStats();
      this.refreshPodResources();
      this.refreshPodUsageStats();
      this.refreshRecommendation();
      this.startPolling();
    },
    startPolling() {
      const interval = parseInt(this.refreshIntervalValue, 10);
      if (!(interval > 0)) {
        return;
      }
      // Live data: node usage and per-pod usage ranges
      this.refreshIntervalId = setInterval(() => {
        this.refreshStats();
        this.refreshPodUsageStats();
      }, interval);
      // Slow-changing data: pod requests/limits are captured by the server
      // every 30 minutes, so polling them at the live cadence is pointless
      this.podResourcesIntervalId = setInterval(() => {
        this.refreshPodResources();
      }, POD_RESOURCES_REFRESH_INTERVAL_MS);
    },
    stopPolling() {
      if (this.refreshIntervalId) {
        clearInterval(this.refreshIntervalId);
        this.refreshIntervalId = null;
      }
      if (this.podResourcesIntervalId) {
        clearInterval(this.podResourcesIntervalId);
        this.podResourcesIntervalId = null;
      }
    },
    async refreshStats() {
      try {
        const result = await StatsApi.getNodes(this.statsEtag);
        this.statsEtag = result.etag || this.statsEtag;
        if (result.notModified) {
          return;
        }
        const stats = result.data?.stats || [];
        const fingerprint = BuildStatsFingerprint(stats);
        if (fingerprint === this.statsFingerprint) {
          return;
        }
        this.stats = stats;
        this.statsFingerprint = fingerprint;
        this.updateCharts();
      } catch (error) {
        if (!this.handleAccessError(error)) {
          handleError(error);
        }
      }
    },
    async refreshPodResources() {
      try {
        const result = await StatsApi.getPodResources(this.podResourcesEtag);
        this.podResourcesEtag = result.etag || this.podResourcesEtag;
        if (result.notModified) {
          return;
        }
        this.podResources = result.data?.podResources || [];
        if (this.podResources.length > 0) {
          this.podResourcesTimestamp = this.podResources[0].timestamp;
        }
      } catch (error) {
        if (!this.handleAccessError(error)) {
          handleError(error);
        }
      }
    },
    async refreshPodUsageStats() {
      try {
        const result = await StatsApi.getPodUsage(this.podUsageEtag);
        this.podUsageEtag = result.etag || this.podUsageEtag;
        if (result.notModified) {
          return;
        }
        this.podUsageStats = result.data?.podUsageStats || [];
      } catch (error) {
        if (!this.handleAccessError(error)) {
          handleError(error);
        }
      }
    },
    async refreshRecommendation() {
      try {
        const result = await StatsApi.getRecommendation(
          this.recommendationEtag,
        );
        this.recommendationEtag = result.etag || this.recommendationEtag;
        if (result.notModified) {
          return;
        }
        this.recommendationEnabled = result.data?.enabled === true;
        this.recommendation = result.data?.recommendation || null;
      } catch (error) {
        if (!this.handleAccessError(error)) {
          handleError(error);
        }
      }
    },
    async regenerateRecommendation() {
      this.regenerating = true;
      try {
        // The server answers 202 and generates in the background; poll the
        // GET endpoint until the `generating` flag clears.
        await StatsApi.regenerateRecommendation();
        // The cached recommendation may change: drop the etag so the first
        // poll fetches the payload instead of answering 304.
        this.recommendationEtag = null;
        for (let attempt = 0; attempt < RECOMMENDATION_POLL_MAX_ATTEMPTS; attempt++) {
          await new Promise((resolve) =>
            setTimeout(resolve, RECOMMENDATION_POLL_INTERVAL_MS),
          );
          if (this.disposed) {
            return;
          }
          const result = await StatsApi.getRecommendation(
            this.recommendationEtag,
          );
          this.recommendationEtag = result.etag || this.recommendationEtag;
          if (result.notModified) {
            continue;
          }
          this.recommendationEnabled = result.data?.enabled === true;
          this.recommendation = result.data?.recommendation || null;
          if (result.data?.generating === false) {
            break;
          }
        }
      } catch (error) {
        if (!this.handleAccessError(error)) {
          handleError(error);
        }
      } finally {
        this.regenerating = false;
      }
    },
    renderMarkdown(text) {
      return renderSafeMarkdown(text);
    },
    // Format raw millicores number to human-readable CPU string
    formatCpuRaw(millicores) {
      if (millicores === null || millicores === undefined) return "-";
      if (millicores >= 1000) return `${(millicores / 1000).toFixed(2)}`;
      return `${Math.round(millicores)}m`;
    },
    // Format raw KiB number to human-readable memory string
    formatMemRaw(kib) {
      if (kib === null || kib === undefined) return "-";
      if (kib >= 1024 * 1024) return `${(kib / (1024 * 1024)).toFixed(2)}Gi`;
      if (kib >= 1024) return `${(kib / 1024).toFixed(2)}Mi`;
      return `${Math.round(kib)}Ki`;
    },
    updateCharts() {
      const statsByNode = {};
      for (const s of this.stats) {
        if (!statsByNode[s.node]) statsByNode[s.node] = [];
        statsByNode[s.node].push(s);
      }

      Object.values(statsByNode).forEach((arr) =>
        arr.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp)),
      );

      // Missing usage (metrics-server unavailable) is plotted as null so the
      // chart shows a gap instead of a misleading zero
      this.cpuChartSeries = Object.keys(statsByNode).map((node) => ({
        name: node,
        data: statsByNode[node].map((s) => [
          new Date(s.timestamp).getTime(),
          s.cpuUsage === null || s.cpuUsage === undefined
            ? null
            : Number(s.cpuUsage.toFixed(2)),
        ]),
      }));
      this.memoryChartSeries = Object.keys(statsByNode).map((node) => ({
        name: node,
        data: statsByNode[node].map((s) => [
          new Date(s.timestamp).getTime(),
          s.memoryUsage === null || s.memoryUsage === undefined
            ? null
            : Number(s.memoryUsage.toFixed(2)),
        ]),
      }));
      this.podsChartSeries = Object.keys(statsByNode).map((node) => ({
        name: node,
        data: statsByNode[node].map((s) => [
          new Date(s.timestamp).getTime(),
          s.pods || 0,
        ]),
      }));
    },
    formatTimestamp(timestamp) {
      if (!timestamp) return "";
      const date = new Date(timestamp);
      return date.toLocaleString();
    },
    // Parse Kubernetes CPU string to millicores (number)
    _parseCpuToMillicores(val) {
      if (!val) return null;
      if (val.endsWith("m")) return parseFloat(val);
      const n = parseFloat(val);
      return isNaN(n) ? null : n * 1000;
    },
    // Parse Kubernetes memory string to MiB (number)
    _parseMemoryToMiB(val) {
      if (!val) return null;
      if (val.endsWith("Ki")) return parseFloat(val) / 1024;
      if (val.endsWith("Mi")) return parseFloat(val);
      if (val.endsWith("Gi")) return parseFloat(val) * 1024;
      if (val.endsWith("Ti")) return parseFloat(val) * 1024 * 1024;
      if (val.endsWith("k") || val.endsWith("K")) return parseFloat(val) / 1000;
      if (val.endsWith("M")) return parseFloat(val);
      if (val.endsWith("G")) return parseFloat(val) * 1000;
      const n = parseFloat(val);
      return isNaN(n) ? null : n / (1024 * 1024);
    },
    _formatCpu(millicores) {
      if (millicores === null || isNaN(millicores)) return "-";
      if (millicores >= 1000) return `${(millicores / 1000).toFixed(2)}`;
      return `${Math.round(millicores)}m`;
    },
    _formatMemory(mib) {
      if (mib === null || isNaN(mib)) return "-";
      if (mib >= 1024) return `${(mib / 1024).toFixed(2)}Gi`;
      return `${Math.round(mib)}Mi`;
    },
    _buildAggregates(groupKey) {
      const groups = {};
      for (const pod of this.podResources) {
        const key = pod[groupKey] || "N/A";
        if (!groups[key]) {
          groups[key] = {
            cpuReq: 0,
            cpuLim: 0,
            cpuUse: 0,
            memReq: 0,
            memLim: 0,
            memUse: 0,
            hasCpuReq: false,
            hasCpuLim: false,
            hasCpuUse: false,
            hasMemReq: false,
            hasMemLim: false,
            hasMemUse: false,
          };
        }
        const g = groups[key];
        const cpuReq = this._parseCpuToMillicores(pod.cpuRequest);
        const cpuLim = this._parseCpuToMillicores(pod.cpuLimit);
        const cpuUse = this._parseCpuToMillicores(pod.cpuUsage);
        const memReq = this._parseMemoryToMiB(pod.memoryRequest);
        const memLim = this._parseMemoryToMiB(pod.memoryLimit);
        const memUse = this._parseMemoryToMiB(pod.memoryUsage);
        if (cpuReq !== null && !isNaN(cpuReq)) {
          g.cpuReq += cpuReq;
          g.hasCpuReq = true;
        }
        if (cpuLim !== null && !isNaN(cpuLim)) {
          g.cpuLim += cpuLim;
          g.hasCpuLim = true;
        }
        if (cpuUse !== null && !isNaN(cpuUse)) {
          g.cpuUse += cpuUse;
          g.hasCpuUse = true;
        }
        if (memReq !== null && !isNaN(memReq)) {
          g.memReq += memReq;
          g.hasMemReq = true;
        }
        if (memLim !== null && !isNaN(memLim)) {
          g.memLim += memLim;
          g.hasMemLim = true;
        }
        if (memUse !== null && !isNaN(memUse)) {
          g.memUse += memUse;
          g.hasMemUse = true;
        }
      }
      return Object.entries(groups)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, g]) => ({
          [groupKey]: key,
          cpuRequest: g.hasCpuReq ? this._formatCpu(g.cpuReq) : "-",
          cpuLimit: g.hasCpuLim ? this._formatCpu(g.cpuLim) : "-",
          cpuUsage: g.hasCpuUse ? this._formatCpu(g.cpuUse) : "-",
          memoryRequest: g.hasMemReq ? this._formatMemory(g.memReq) : "-",
          memoryLimit: g.hasMemLim ? this._formatMemory(g.memLim) : "-",
          memoryUsage: g.hasMemUse ? this._formatMemory(g.memUse) : "-",
        }));
    },
  },
};
</script>

<style scoped>
#stats-page {
  display: flex;
  flex-direction: column;
  gap: 2em;
}

#stats-layout {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(25em, 1fr));
  gap: 2em;
}

.no-data {
  text-align: center;
  padding: 2em;
}

.timestamp-info {
  margin-top: 1em;
  font-size: 0.85em;
}

.table-scroll {
  overflow-x: auto;
  width: 100%;
}

.table-scroll td {
  white-space: nowrap;
}

.table-scroll td,
.table-scroll th {
  font-size: 0.9em;
}

.usage-range {
  display: inline-flex;
  align-items: center;
  gap: 0.1em;
}

.cell-sub {
  font-size: 0.8em;
  opacity: 0.5;
  margin-top: 0.15em;
}

.range-bound {
  font-size: 0.82em;
  opacity: 0.5;
  font-weight: normal;
}

.range-latest {
  font-size: 1em;
  font-weight: 600;
}

.range-sep {
  font-size: 0.75em;
  opacity: 0.4;
}

#stats-recommendation {
  border: 1px solid var(--pico-muted-border-color);
  border-radius: 0.5em;
  padding: 1.5em;
}

.recommendation-header {
  display: grid;
  grid-template-columns: 1fr auto auto;
  align-items: center;
  gap: 1em;
}

.recommendation-header h3 {
  margin-bottom: 0;
}

.recommendation-header h3 i {
  margin-right: 0.3em;
}

.rec-regenerate,
.rec-refresh {
  margin-bottom: 0;
  width: auto;
  font-size: 0.8em;
  padding: 0.3em 0.8em;
}

.rec-section {
  margin-top: 1em;
}

.rec-section h6 {
  margin-bottom: 0.5em;
}

.rec-content {
  line-height: 1.5;
  font-size: 0.9em;
}

.rec-content h2 {
  font-size: 1.1em;
  margin: 0.8em 0 0.3em 0;
}

.rec-content h3 {
  font-size: 1em;
  margin: 0.6em 0 0.2em 0;
}

.rec-content p {
  margin: 0.3em 0;
}

.rec-content ul,
.rec-content ol {
  margin: 0.2em 0;
  padding-left: 1.5em;
}

.rec-content li {
  margin: 0.15em 0;
}

.rec-generated-at {
  opacity: 0.6;
  font-size: 0.8em;
}
</style>

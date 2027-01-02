import { defineStore, acceptHMRUpdate } from "pinia";
import { AuthService } from "~~/services/AuthService";
import Config from "~~/services/Config";
import { ResourceService } from "~~/services/ResourceService";
import { handleStaleObjectError } from "~~/services/KubernetesUtils";
import { permissionDenialForError } from "~~/services/PermissionErrors";
import { FilterKubernetesItems, ParseKeywords } from "~~/services/KeywordFilter";
import { CurrentUserStore } from "~~/stores/CurrentUserStore";
import axios from "axios";
import { UtilsDecompressData } from "~/services/Utils";

// Map from old-style data keys (e.g. 'pods') to new type IDs (e.g. 'pod')
const OLD_KEY_TO_TYPE: { [key: string]: string } = {
  pods: "pod",
  deployments: "deployment",
  statefulsets: "statefulset",
  daemonSets: "daemonset",
  jobs: "job",
  cronjobs: "cronjob",
  services: "service",
  ingresses: "ingress",
  configMaps: "configmap",
  pvcs: "pvc",
  secrets: "secret",
  serviceAccounts: "serviceaccount",
  roles: "role",
  roleBindings: "rolebinding",
  namespaces: "namespace",
  nodes: "node",
  pvs: "pv",
  clusterRoles: "clusterrole",
  clusterRoleBindings: "clusterrolebinding",
  customResourceDefinitions: "customresourcedefinition",
};

// Reverse: new type ID -> old-style data key
const TYPE_TO_OLD_KEY: { [key: string]: string } = {};
for (const [oldKey, typeId] of Object.entries(OLD_KEY_TO_TYPE)) {
  TYPE_TO_OLD_KEY[typeId] = oldKey;
}

// Bounded background-refresh retries for stale cache entries: a per-type
// counter caps the 2s retry loop so it cannot spin forever when the backend
// keeps answering "stale".
const STALE_RETRY_MAX_ATTEMPTS = 3;
const STALE_RETRY_DELAY_MS = 2000;

const CLUSTER_SCOPED_TYPES = new Set<string>([
  "namespace",
  "node",
  "pv",
  "clusterrole",
  "clusterrolebinding",
  "customresourcedefinition",
]);

export const KubernetesObjectStore = defineStore("KubernetesObjectStore", {
  state: () => {
    // Pre-initialize all old-style data keys as empty arrays so per-type components
    // can safely read .length before any data is fetched
    const initialData: { [key: string]: any[] } = {};
    for (const oldKey of Object.keys(OLD_KEY_TO_TYPE)) {
      initialData[oldKey] = [];
    }
    return {
      data: initialData,
      dataFull: {} as { [key: string]: any[] },
      selectedTypes: [] as string[],
      filter: { keyword: "", namespace: "" },
      lastCall: { payload: {} as any, type: "" },
      hasEverLoaded: false,
      // Scope (or "admin-role") required by the last 403, if any
      permissionError: null as string | null,
      // Per-type request state so independent tiles can render their own
      // loading/error state instead of the global list flags
      loadingTypes: {} as { [key: string]: boolean },
      loadErrors: {} as { [key: string]: string },
      // Freshness metadata of the last cached response, per type
      cachedAtByType: {} as { [key: string]: string },
      statusByType: {} as { [key: string]: string },
      _pendingCacheRequests: {} as { [key: string]: boolean },
      _forceAfterPending: {} as { [key: string]: boolean },
      _staleRetryCounts: {} as { [key: string]: number },
      _staleRetryTimers: {} as {
        [key: string]: ReturnType<typeof setTimeout> | null;
      },
    };
  },

  getters: {
    loading(state): boolean {
      return Object.values(state.loadingTypes).some(Boolean);
    },
  },

  actions: {
    // Backward-compatible getter methods for original per-type components
    async getPods() {
      await this.getObject("pod", {
        object: "pod",
        command: "get",
        argument: "-A",
      });
    },
    async getEvents() {
      await this.getObject("events", {
        object: "events",
        command: "get",
        argument: "-A",
      });
    },
    async getDeployments() {
      await this.getObject("deployment", {
        object: "deployment",
        command: "get",
        argument: "-A",
      });
    },
    async getStatefulSets() {
      await this.getObject("statefulset", {
        object: "statefulset",
        command: "get",
        argument: "-A",
      });
    },
    async getDaemonSets() {
      await this.getObject("daemonset", {
        object: "daemonset",
        command: "get",
        argument: "-A",
      });
    },
    async getJobs() {
      await this.getObject("job", {
        object: "job",
        command: "get",
        argument: "-A",
      });
    },
    async getCronJobs() {
      await this.getObject("cronjob", {
        object: "cronjob",
        command: "get",
        argument: "-A",
      });
    },
    async getServices() {
      await this.getObject("service", {
        object: "service",
        command: "get",
        argument: "-A",
      });
    },
    async getIngresses() {
      await this.getObject("ingress", {
        object: "ingress",
        command: "get",
        argument: "-A",
      });
    },
    async getConfigMaps() {
      await this.getObject("configmap", {
        object: "configmap",
        command: "get",
        argument: "-A",
      });
    },
    async getPvcs() {
      await this.getObject("pvc", {
        object: "pvc",
        command: "get",
        argument: "-A",
      });
    },
    async getSecrets() {
      await this.getObject("secret", {
        object: "secret",
        command: "get",
        argument: "-A",
      });
    },
    async getServiceAccounts() {
      await this.getObject("serviceaccount", {
        object: "serviceaccount",
        command: "get",
        argument: "-A",
      });
    },
    async getRoles() {
      await this.getObject("role", {
        object: "role",
        command: "get",
        argument: "-A",
      });
    },
    async getRoleBindings() {
      await this.getObject("rolebinding", {
        object: "rolebinding",
        command: "get",
        argument: "-A",
      });
    },
    async getNamespaces() {
      await this.getObject("namespace", {
        object: "namespace",
        command: "get",
        argument: "",
      });
    },
    async getNodes() {
      await this.getObject("node", {
        object: "node",
        command: "get",
        argument: "",
      });
    },
    async getPvs() {
      await this.getObject("pv", {
        object: "pv",
        command: "get",
        argument: "",
      });
    },
    async getClusterRoles() {
      await this.getObject("clusterrole", {
        object: "clusterrole",
        command: "get",
        argument: "",
      });
    },
    async getClusterRoleBindings() {
      await this.getObject("clusterrolebinding", {
        object: "clusterrolebinding",
        command: "get",
        argument: "",
      });
    },
    async getCustomResourceDefinitions() {
      await this.getObject("customresourcedefinition", {
        object: "customresourcedefinition",
        command: "get",
        argument: "",
      });
    },

    async loadSelectedTypes() {
      this.selectedTypes = await ResourceService.getUserSelections();
    },
    isTypeSelected(type: string): boolean {
      return this.selectedTypes.includes(type);
    },
    setFilterNamespace(namespace: string) {
      this.filter.namespace = namespace;
      this.applyFilter(this.lastCall.type);
    },
    setFilterKeyword(keyword: string) {
      this.filter.keyword = keyword;
      this.applyFilter(this.lastCall.type);
    },
    async refreshLast() {
      if (this.lastCall.type) {
        await this.getObject(this.lastCall.type, this.lastCall.payload);
      }
    },
    defaultListPayload(type: string) {
      return {
        object: type,
        command: "get",
        argument: CLUSTER_SCOPED_TYPES.has(type) ? "" : "-A",
      };
    },
    /**
     * Cached reload of a type's full list (type switches, polling, leaving a
     * drill-down). Never bypasses the server cache, even for admins.
     */
    async refreshType(type: string) {
      this._cancelTypeRetry(type);
      this._staleRetryCounts[type] = 0;
      this.permissionError = null;
      await this.getObject(type, this.defaultListPayload(type));
    },
    /**
     * Forced server-cache invalidation and refresh. Used after mutating
     * operations (delete, scale, rollout restart, …) and by the explicit
     * refresh action; the server only honours ?force=true for admins.
     */
    async invalidateAndRefresh(type: string) {
      this._cancelTypeRetry(type);
      // A user-triggered load restarts the background-refresh budget
      this._staleRetryCounts[type] = 0;
      this.permissionError = null;
      const typeInfo =
        (this as any).lastCall?.type === type
          ? (this as any).lastCall.payload
          : this.defaultListPayload(type);
      await this.getObject(type, typeInfo, { force: true });
    },
    _cancelTypeRetry(type: string) {
      const timer = this._staleRetryTimers[type];
      if (timer) {
        clearTimeout(timer);
      }
      delete this._staleRetryTimers[type];
    },
    _scheduleTypeRetry(type: string): boolean {
      this._cancelTypeRetry(type);
      const attempts = this._staleRetryCounts[type] ?? 0;
      if (attempts >= STALE_RETRY_MAX_ATTEMPTS) {
        return false;
      }
      this._staleRetryCounts[type] = attempts + 1;
      this._staleRetryTimers[type] = setTimeout(() => {
        delete this._staleRetryTimers[type];
        this.getObjectCached(type);
      }, STALE_RETRY_DELAY_MS);
      return true;
    },
    clearPermissionError() {
      this.permissionError = null;
    },
    recordPermissionError(error: unknown): boolean {
      const denial = permissionDenialForError(error);
      if (!denial) {
        return false;
      }
      this.permissionError = denial.scope || "k8s:read";
      return true;
    },
    async getObject(type: string, payload: any, options?: { force?: boolean }) {
      this.lastCall.type = type;
      this.lastCall.payload = payload;

      // Use cached endpoint for full-list get requests
      if (
        payload.command === "get" &&
        (payload.argument === "-A" ||
          payload.argument === "" ||
          payload.argument === undefined ||
          payload.argument === null)
      ) {
        return this.getObjectCached(type, options?.force === true);
      }

      // For other commands (describe, delete, etc.), use existing POST endpoint
      this.loadingTypes[type] = true;
      this.getObjectFull(type, payload)
        .then(async () => {
          this.hasEverLoaded = true;
          this.permissionError = null;
          delete this.loadErrors[type];
          return this.applyFilter(type);
        })
        .catch(async (error) => {
          if (await handleStaleObjectError(error, type)) {
            return;
          }
          if (this.recordPermissionError(error)) {
            return;
          }
          this.loadErrors[type] = `Could not load ${type} data.`;
          console.error(error);
        })
        .finally(() => {
          this.loadingTypes[type] = false;
        });
    },

    async getObjectCached(type: string, forceRequested: boolean = false) {
      // Prevent duplicate in-flight requests for the same type; an explicit
      // forced request is queued to run once the pending one settles.
      if (this._pendingCacheRequests[type]) {
        if (forceRequested) {
          this._forceAfterPending[type] = true;
        }
        return;
      }

      this._pendingCacheRequests[type] = true;
      this._cancelTypeRetry(type);
      this.loadingTypes[type] = true;

      // The server only honours ?force=true for admins (it clears the shared
      // cache and runs a synchronous kubectl get). Non-admins still reload,
      // just without server-side cache invalidation, so they are not sent a
      // forced URL that would be rejected with 403.
      const force = forceRequested && CurrentUserStore().hasAdminScope;

      try {
        const url = await ResourceService.getDataUrl(type, force);
        const response = await axios.get(
          url,
          await AuthService.getAuthHeader(),
        );
        const { data, cachedAt, status } = response.data;
        if (cachedAt) {
          this.cachedAtByType[type] = cachedAt;
        }
        this.statusByType[type] = status;

        // An entry past the server's maximum served age carries no data; show
        // an empty list and retry with the bounded budget while the background
        // refresh catches up instead of decompressing a missing payload.
        if (status === "expired") {
          this.dataFull[type] = [];
          this.applyFilter(type);
          this.hasEverLoaded = true;
          this.permissionError = null;
          delete this.loadErrors[type];
          if (!this._scheduleTypeRetry(type)) {
            this.loadingTypes[type] = false;
          }
          return;
        }

        // No usable payload yet (e.g. "loading"): keep the type loading and
        // retry within the budget so the spinner cannot hang forever.
        if (
          status === "loading" ||
          (status !== "fresh" && status !== "stale") ||
          data === undefined ||
          data === null
        ) {
          if (!this._scheduleTypeRetry(type)) {
            this.loadingTypes[type] = false;
          }
          return;
        }

        const items: any[] = [];
        const parsed = JSON.parse(await UtilsDecompressData(data));
        for (const item of parsed.items || []) {
          items.push(item);
        }
        this.dataFull[type] = items;
        this.applyFilter(type);
        this.hasEverLoaded = true;
        this.permissionError = null;
        delete this.loadErrors[type];

        if (status === "fresh") {
          this._staleRetryCounts[type] = 0;
          this._cancelTypeRetry(type);
          this.loadingTypes[type] = false;
        } else if (!this._scheduleTypeRetry(type)) {
          // Stale with the background-refresh retry budget exhausted: settle
          // as a terminal state instead of spinning forever.
          this.loadingTypes[type] = false;
        }
      } catch (error) {
        this._cancelTypeRetry(type);
        this._staleRetryCounts[type] = 0;
        if (!this.recordPermissionError(error)) {
          this.loadErrors[type] = `Could not load ${type} data.`;
          console.error(error);
        }
        this.loadingTypes[type] = false;
      } finally {
        this._pendingCacheRequests[type] = false;
        if (this._forceAfterPending[type]) {
          delete this._forceAfterPending[type];
          await this.getObjectCached(type, true);
        }
      }
    },
    async getObjectFull(type: string, payload: any) {
      await axios
        .post(
          `${(await Config.get()).SERVER_URL}/kubectl/command`,
          payload,
          await AuthService.getAuthHeader(),
        )
        .then(async (response) => {
          const items: any[] = [];
          const parsed = JSON.parse(
            await UtilsDecompressData(response.data.result),
          );
          for (const item of parsed.items || []) {
            items.push(item);
          }
          this.dataFull[type] = items;
        });
    },
    async applyFilter(type: string) {
      const items = FilterKubernetesItems(
        this.dataFull[type] || [],
        this.filter.namespace,
        ParseKeywords(this.filter.keyword),
      );
      this.data[type] = items;
      // Also set old-style data key for backward compatibility with original components
      const oldKey = TYPE_TO_OLD_KEY[type];
      if (oldKey) {
        this.data[oldKey] = items;
      }
    },
  },
});

if (import.meta.hot) {
  import.meta.hot.accept(
    acceptHMRUpdate(KubernetesObjectStore, import.meta.hot),
  );
}

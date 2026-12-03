import * as cron from "node-cron";
import * as fse from "fs-extra";
import * as path from "path";
import { Config } from "../Config";
import { KubeCtlExecutorGetInstance } from "../kubectl/KubeCtlExecutor";
import { OTelLogger } from "../OTelContext";
import { NormalizeError } from "../ErrorHandling";

const logger = OTelLogger().createModuleLogger("CrdScanner");

export interface ResourceType {
  id: string;
  name: string;
  namespaced: boolean;
  isCrd: boolean;
  group: string;
}

const BUILT_IN_RESOURCES: ResourceType[] = [
  { id: "pod", name: "Pods", namespaced: true, isCrd: false, group: "" },
  { id: "events", name: "Events", namespaced: true, isCrd: false, group: "" },
  {
    id: "deployment",
    name: "Deployments",
    namespaced: true,
    isCrd: false,
    group: "apps",
  },
  {
    id: "statefulset",
    name: "StatefulSets",
    namespaced: true,
    isCrd: false,
    group: "apps",
  },
  {
    id: "daemonset",
    name: "DaemonSets",
    namespaced: true,
    isCrd: false,
    group: "apps",
  },
  {
    id: "replicaset",
    name: "ReplicaSets",
    namespaced: true,
    isCrd: false,
    group: "apps",
  },
  { id: "job", name: "Jobs", namespaced: true, isCrd: false, group: "batch" },
  {
    id: "cronjob",
    name: "CronJobs",
    namespaced: true,
    isCrd: false,
    group: "batch",
  },
  {
    id: "service",
    name: "Services",
    namespaced: true,
    isCrd: false,
    group: "",
  },
  {
    id: "ingress",
    name: "Ingresses",
    namespaced: true,
    isCrd: false,
    group: "networking.k8s.io",
  },
  {
    id: "networkpolicy",
    name: "Network Policies",
    namespaced: true,
    isCrd: false,
    group: "networking.k8s.io",
  },
  {
    id: "configmap",
    name: "ConfigMap",
    namespaced: true,
    isCrd: false,
    group: "",
  },
  { id: "pvc", name: "PVC", namespaced: true, isCrd: false, group: "" },
  { id: "secret", name: "Secrets", namespaced: true, isCrd: false, group: "" },
  {
    id: "serviceaccount",
    name: "Service Accounts",
    namespaced: true,
    isCrd: false,
    group: "",
  },
  {
    id: "hpa",
    name: "Horizontal Pod Autoscalers",
    namespaced: true,
    isCrd: false,
    group: "autoscaling",
  },
  {
    id: "pdb",
    name: "Pod Disruption Budgets",
    namespaced: true,
    isCrd: false,
    group: "policy",
  },
  {
    id: "role",
    name: "Roles",
    namespaced: true,
    isCrd: false,
    group: "rbac.authorization.k8s.io",
  },
  {
    id: "rolebinding",
    name: "Role Bindings",
    namespaced: true,
    isCrd: false,
    group: "rbac.authorization.k8s.io",
  },
  {
    id: "namespace",
    name: "Namespaces",
    namespaced: false,
    isCrd: false,
    group: "",
  },
  { id: "node", name: "Nodes", namespaced: false, isCrd: false, group: "" },
  {
    id: "pv",
    name: "PV",
    namespaced: false,
    isCrd: false,
    group: "",
  },
  {
    id: "storageclass",
    name: "Storage Classes",
    namespaced: false,
    isCrd: false,
    group: "storage.k8s.io",
  },
  {
    id: "clusterrole",
    name: "Cluster Roles",
    namespaced: false,
    isCrd: false,
    group: "rbac.authorization.k8s.io",
  },
  {
    id: "clusterrolebinding",
    name: "Cluster Role Bindings",
    namespaced: false,
    isCrd: false,
    group: "rbac.authorization.k8s.io",
  },
  {
    id: "customresourcedefinition",
    name: "Custom Resource Definitions",
    namespaced: false,
    isCrd: false,
    group: "apiextensions.k8s.io",
  },
];

const CRD_SCAN_INTERVAL = "0 0 * * *"; // Daily at midnight
const RESOURCES_FILE = "available-resources.json";

let availableResources: ResourceType[] = [...BUILT_IN_RESOURCES];
let resourcesFilePath: string;
let scanPromise: Promise<void> | null = null;

/**
 * Raised when an explicit refresh is requested while a scan (startup, cron
 * or another refresh) is already running.
 */
export class CrdScanInProgressError extends Error {
  public readonly code = "CRD_SCAN_IN_PROGRESS";

  constructor(message = "A CRD scan is already in progress") {
    super(message);
    this.name = "CrdScanInProgressError";
  }
}

export function CrdScannerIsScanning(): boolean {
  return scanPromise !== null;
}

export function CrdScannerGetAvailableResources(): ResourceType[] {
  return [...availableResources];
}

export function CrdScannerGetBuiltinResources(): string[] {
  return BUILT_IN_RESOURCES.map((r) => r.id);
}

/**
 * Rebuilds a resource list so its non-CRD portion always mirrors the
 * built-ins of the running release: newly added built-ins appear, retired
 * ones disappear, and live CRDs from the previous list are preserved.
 * CRDs whose id now matches a built-in are dropped to avoid duplicates.
 */
export function CrdScannerReconcileAvailableResources(
  resources: ResourceType[],
): ResourceType[] {
  const builtInIds = new Set(BUILT_IN_RESOURCES.map((r) => r.id));
  const crds = new Map<string, ResourceType>();
  for (const resource of resources) {
    if (resource.isCrd && !builtInIds.has(resource.id)) {
      crds.set(resource.id, resource);
    }
  }
  return [...BUILT_IN_RESOURCES, ...crds.values()];
}

export async function CrdScannerInit(config: Config): Promise<void> {
  resourcesFilePath = path.join(config.DATA_DIR, RESOURCES_FILE);
  logger.info(`Resources file path: ${resourcesFilePath}`);

  // Immediately make standard built-in resources available
  availableResources = [...BUILT_IN_RESOURCES];

  // Load previously saved CRDs from disk if available
  await loadFromDisk();

  // Older deployments persisted the built-ins of their release: reconcile
  // so new built-in types appear and retired ones disappear
  availableResources =
    CrdScannerReconcileAvailableResources(availableResources);

  // Schedule daily CRD scan
  cron.schedule(CRD_SCAN_INTERVAL, async () => {
    logger.info("Running scheduled CRD scan");
    await startScan();
  });

  // Initial CRD scan - run asynchronously so server startup is not blocked
  startScan().catch((error) => {
    logger.error(`Initial CRD scan failed: ${NormalizeError(error).message}`, error);
  });
}

/**
 * Explicit refresh: reject while another scan is running (the endpoint must
 * not queue a second full CRD read), otherwise join/start the shared scan.
 */
export async function CrdScannerRefresh(): Promise<ResourceType[]> {
  if (scanPromise) {
    throw new CrdScanInProgressError();
  }
  await startScan();
  return CrdScannerGetAvailableResources();
}

/**
 * Single-flight: concurrent cron/startup refreshes share one scan. The
 * promise is assigned synchronously before the first await.
 */
function startScan(): Promise<void> {
  if (!scanPromise) {
    scanPromise = scanCrds().finally(() => {
      scanPromise = null;
    });
  }
  return scanPromise;
}

async function scanCrds(): Promise<void> {
  logger.info("Scanning cluster for CRDs...");
  try {
    // Only id/name/namespaced/group are persisted below: the full OpenAPI
    // schemas carried by the CRD list are discarded, never stored.
    const commandOutput = await KubeCtlExecutorGetInstance().executeRawCommand(
      ["get", "customresourcedefinition", "-o", "json"],
      30000,
    );

    const crdList = JSON.parse(commandOutput);

    const crdResources: ResourceType[] = [];
    if (crdList.items) {
      for (const crd of crdList.items) {
        const names = crd.spec?.names;
        const group = crd.spec?.group || "";
        if (!names || !names.plural) continue;

        const id = names.plural;
        // Skip if already a built-in resource (avoid duplicates)
        if (BUILT_IN_RESOURCES.some((r) => r.id === id)) continue;

        const displayName = names.kind || names.plural;
        const namespaced = crd.spec?.scope === "Namespaced";

        crdResources.push({
          id,
          name: `${displayName} (CRD)`,
          namespaced,
          isCrd: true,
          group,
        });
      }
    }

    // Merge: built-ins (always mirroring this release) + live CRDs; CRDs
    // no longer present in the cluster are dropped
    const crdMap = new Map<string, ResourceType>();
    for (const crd of crdResources) crdMap.set(crd.id, crd);

    availableResources = CrdScannerReconcileAvailableResources(
      Array.from(crdMap.values()),
    );
    await saveToDisk();
    logger.info(
      `CRD scan complete: ${availableResources.length} total resources (${crdMap.size} CRDs)`,
    );
  } catch (error) {
    logger.error(`CRD scan failed: ${NormalizeError(error).message}`, error);
    // If we already have data on disk, keep using it
    if (availableResources.length === 0) {
      availableResources = [...BUILT_IN_RESOURCES];
    }
  }
}

async function loadFromDisk(): Promise<void> {
  try {
    if (await fse.pathExists(resourcesFilePath)) {
      const data = await fse.readJson(resourcesFilePath);
      if (data && Array.isArray(data) && data.length > 0) {
        availableResources = data;
        logger.info(`Loaded ${availableResources.length} resources from disk`);
      }
    }
  } catch (error) {
    logger.warn(`Could not load resources from disk: ${NormalizeError(error).message}`);
  }
}

async function saveToDisk(): Promise<void> {
  try {
    await fse.ensureDir(path.dirname(resourcesFilePath));
    await fse.writeJson(resourcesFilePath, availableResources, { spaces: 2 });
  } catch (error) {
    logger.error(`Failed to save resources to disk: ${NormalizeError(error).message}`, error);
  }
}

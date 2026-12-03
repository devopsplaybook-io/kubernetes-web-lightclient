/**
 * I/O for the workload -> pods drill-down. Everything goes through the
 * existing validated /api/kubectl routes: no new server surface, no direct
 * Kubernetes access.
 */
import axios from "axios";
import { AuthService } from "~~/services/AuthService";
import Config from "~~/services/Config";
import { UtilsDecompressData } from "~/services/Utils";
import {
  BuildPodSelector,
  PodWarningEvents,
  ResolveWorkloadPods,
  type WorkloadKind,
} from "~~/services/WorkloadPods";
import { LoadTypeItems } from "~~/services/GlobalSearchService";

function WorkloadError(error: unknown, fallback: string): Error {
  if (axios.isAxiosError(error)) {
    const status = error.response?.status;
    const serverMessage = (error.response?.data as { error?: string })?.error;
    if (status === 404) {
      return new Error(
        "This workload no longer exists — it may have been deleted since the list was loaded.",
      );
    }
    if (status === 429) {
      return new Error("Server is busy, please retry in a moment.");
    }
    if (status === 400 && serverMessage) {
      return new Error(serverMessage);
    }
  }
  return new Error(fallback);
}

export async function PostKubectl(
  payload: Record<string, unknown>,
  fallback: string,
): Promise<any> {
  try {
    const response = await axios.post(
      `${(await Config.get()).SERVER_URL}/kubectl/command`,
      payload,
      await AuthService.getAuthHeader(),
    );
    return JSON.parse(await UtilsDecompressData(response.data.result));
  } catch (error) {
    // Keep the HTTP error for 403s so the view can name the missing scope.
    if (axios.isAxiosError(error) && error.response?.status === 403) {
      throw error;
    }
    throw WorkloadError(error, fallback);
  }
}

/** Client-side namespace scoping for a cached cross-namespace list. */
export function FilterItemsByNamespace(
  items: any[],
  namespace: string,
): any[] {
  if (!namespace) {
    return items || [];
  }
  return (items || []).filter(
    (item) => item?.metadata?.namespace === namespace,
  );
}

/**
 * List objects from the shared cached resource endpoint (store-first), scoped
 * to a namespace when one is given. Only the single-object reads below use the
 * command API.
 */
export async function GetList(
  object: string,
  namespace: string,
): Promise<any[]> {
  return FilterItemsByNamespace(await LoadTypeItems(object), namespace);
}

export interface FetchWorkloadPodsResult {
  workload: any;
  pods: any[];
  strategy: "selector" | "owner";
  selector: string | null;
}

export async function FetchWorkloadPods(input: {
  kind: WorkloadKind;
  name: string;
  namespace: string;
}): Promise<FetchWorkloadPodsResult> {
  const { kind, name, namespace } = input;
  // Only the single workload manifest goes through the command API; the pod
  // (and fallback ReplicaSet/Job) listings come from the shared cached list.
  const workload = await PostKubectl(
    { object: kind, command: "get", namespace, argument: name },
    `Failed to load the ${kind}.`,
  );
  const selector = BuildPodSelector(workload);
  const pods = await LoadTypeItems("pod");

  let replicasets: any[] = [];
  let jobs: any[] = [];
  let forceOwner = false;
  if (selector) {
    const initial = ResolveWorkloadPods({ kind, workload, pods });
    if (initial.pods.length === 0 && kind === "deployment") {
      replicasets = await LoadTypeItems("replicaset");
      forceOwner = replicasets.length > 0;
    }
  } else if (kind === "cronjob") {
    jobs = await LoadTypeItems("job");
  }

  const resolved = ResolveWorkloadPods({
    kind,
    workload,
    pods,
    replicasets,
    jobs,
    forceOwner,
  });
  return { workload, pods: resolved.pods, strategy: resolved.strategy, selector };
}

export async function FetchWarningEvents(
  namespace: string,
  podNames: string[],
): Promise<any[]> {
  if (!podNames || podNames.length === 0) {
    return [];
  }
  const events = await GetList("events", namespace);
  return PodWarningEvents(events, podNames);
}

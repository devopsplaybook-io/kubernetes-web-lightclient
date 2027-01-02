import * as childProcess from "child_process";
import * as crypto from "crypto";
import { promisify } from "util";
import * as zlib from "zlib";
import { RequestQueueGetInstance } from "../queue/RequestQueue";

const gzip = promisify(zlib.gzip);
export const KUBECTL_KILL_GRACE_MS = 2000;

/**
 * Compress kubectl stdout for transport. Asynchronous on purpose: synchronous
 * gzip of multi-megabyte listings blocks the Node event loop.
 */
export async function CompressOutput(stdout: string): Promise<string> {
  const compressed = await gzip(Buffer.from(stdout, "utf8"));
  return compressed.toString("base64");
}

const LAST_APPLIED_ANNOTATION =
  "kubectl.kubernetes.io/last-applied-configuration";

function RedactSecretObject(value: unknown): void {
  if (!value || typeof value !== "object") {
    return;
  }
  const secret = value as {
    data?: unknown;
    stringData?: unknown;
    metadata?: { annotations?: Record<string, unknown> };
  };
  delete secret.data;
  delete secret.stringData;
  if (secret.metadata?.annotations) {
    delete secret.metadata.annotations[LAST_APPLIED_ANNOTATION];
  }
}

/**
 * Removes Secret payloads from a `kubectl get -o json` result (a single
 * object or a list). Names, namespaces, labels and types are kept so the list
 * view still works; `data`, `stringData` and the last-applied configuration
 * annotation are dropped. Invalid JSON throws instead of returning the raw
 * payload, so an unexpected shape can never be written unredacted.
 */
export function RedactSecretPayloads(stdout: string): string {
  const parsed: unknown = JSON.parse(stdout);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Secret list payload is not a JSON object");
  }
  RedactSecretObject(parsed);
  const items = (parsed as { items?: unknown }).items;
  if (Array.isArray(items)) {
    for (const item of items) {
      RedactSecretObject(item);
    }
  }
  return JSON.stringify(parsed);
}

/**
 * True when the argument vector reads Secrets with JSON output. kubectl
 * accepts both `secret` and `secrets`, so the check covers both; the
 * `-o json` guard leaves text output (`noJson:true`) alone because it carries
 * no payload.
 */
export function ShouldRedactSecretGet(args: string[]): boolean {
  if (args.length < 2 || args[0] !== "get") {
    return false;
  }
  if (args[1] !== "secret" && args[1] !== "secrets") {
    return false;
  }
  for (let i = 2; i < args.length - 1; i++) {
    if (args[i] === "-o" && args[i + 1] === "json") {
      return true;
    }
  }
  return false;
}

// Plural kubectl names -> the canonical singular built-in id used by the
// cache route. Unknown names (CRDs, shorthands) are returned unchanged.
const CANONICAL_RESOURCE_NAMES: Record<string, string> = {
  pods: "pod",
  deployments: "deployment",
  statefulsets: "statefulset",
  daemonsets: "daemonset",
  replicasets: "replicaset",
  jobs: "job",
  cronjobs: "cronjob",
  services: "service",
  ingresses: "ingress",
  networkpolicies: "networkpolicy",
  configmaps: "configmap",
  pvcs: "pvc",
  secrets: "secret",
  serviceaccounts: "serviceaccount",
  hpas: "hpa",
  pdbs: "pdb",
  roles: "role",
  rolebindings: "rolebinding",
  namespaces: "namespace",
  nodes: "node",
  pvs: "pv",
  storageclasses: "storageclass",
  clusterroles: "clusterrole",
  clusterrolebindings: "clusterrolebinding",
  customresourcedefinitions: "customresourcedefinition",
  // `events` is its own built-in id and stays as-is.
};

/**
 * Normalize a kubectl resource name so the cache route's singular id and the
 * stats loop's plural name coalesce into a single queue key (e.g. `pod` and
 * `pods`). Unknown/CRD names are left untouched.
 */
export function CanonicalResourceName(name: string): string {
  return CANONICAL_RESOURCE_NAMES[name] ?? name;
}

/**
 * Deduplication key for a kubectl argument vector. Only read-only commands
 * are coalesced; side-effect commands (delete, scale, create, ...) must
 * never share an execution.
 */
export function DedupKeyFor(args: string[]): string | null {
  if (args.length > 0 && args[0] === "logs") {
    // Hash the full argv: identical log requests coalesce, while different
    // pods/containers/--since values stay distinct. Pod names never appear
    // in queue keys (they are logged by the queue).
    return (
      "logs:" +
      crypto
        .createHash("sha256")
        .update(args.join("\u0000"))
        .digest("hex")
        .slice(0, 16)
    );
  }
  if (
    args.length === 5 &&
    args[0] === "get" &&
    args[2] === "-A" &&
    args[3] === "-o" &&
    args[4] === "json"
  ) {
    return `get:${CanonicalResourceName(args[1])}`;
  }
  return null;
}

/**
 * Detects kubectl "object not found" failures. kubectl prints the API error
 * to stderr, e.g. `Error from server (NotFound): pods "x" not found`.
 */
export function IsKubeObjectNotFoundError(error: unknown): boolean {
  if (!error) {
    return false;
  }
  const stderr = (error as { stderr?: unknown }).stderr;
  if (stderr) {
    const stderrText = Buffer.isBuffer(stderr)
      ? stderr.toString("utf8")
      : String(stderr);
    if (stderrText.includes("(NotFound)")) {
      return true;
    }
  }
  return error instanceof Error && error.message.includes("(NotFound)");
}

export class KubeCtlExecutor {
  /**
   * Execute a kubectl get for a full list of objects of a type.
   * Uses the request queue with deduplication by object type.
   * Returns base64-encoded gzip-compressed JSON.
   */
  public executeGetRequest(
    objectType: string,
    timeout?: number,
  ): Promise<string> {
    // Always fetch all namespaces - filtering is done on the client side
    const args = ["get", objectType, "-A", "-o", "json"];
    const isSecretList = objectType === "secret" || objectType === "secrets";
    return this.enqueue(args, timeout, `get:${CanonicalResourceName(objectType)}`)
      .then((stdout) =>
        isSecretList ? RedactSecretPayloads(stdout) : stdout,
      )
      .then(CompressOutput);
  }

  /**
   * Execute a kubectl command from an argument vector. Read-only commands
   * are deduplicated by their argument vector. Secret `get -o json` output is
   * redacted here so the generic command API cannot bypass the cache
   * redaction; raw Secret values are only available through
   * executeSecretReveal.
   * Returns base64-encoded gzip-compressed output.
   */
  public executeCommand(args: string[], timeout?: number): Promise<string> {
    return this.enqueue(args, timeout, DedupKeyFor(args))
      .then((stdout) =>
        ShouldRedactSecretGet(args) ? RedactSecretPayloads(stdout) : stdout,
      )
      .then(CompressOutput);
  }

  /**
   * Read a single Secret with its values. This is the only unredacted Secret
   * path: it is called exclusively by the admin-gated, audited reveal route
   * and never accepts a caller-provided argument vector. Returns base64-
   * encoded gzip-compressed JSON.
   */
  public executeSecretReveal(
    namespace: string,
    name: string,
    timeout?: number,
  ): Promise<string> {
    const args = ["get", "secret", name, "-n", namespace, "-o", "json"];
    return this.enqueue(args, timeout, null).then(CompressOutput);
  }

  /**
   * Execute a kubectl command and return the raw (uncompressed) stdout.
   * Used by background work (stats captures, CRD scans) that parses JSON
   * in-process instead of shipping it to a client.
   */
  public executeRawCommand(
    args: string[],
    timeout?: number,
    key?: string | null,
  ): Promise<string> {
    return this.enqueue(
      args,
      timeout,
      key === undefined ? DedupKeyFor(args) : key,
    );
  }

  private enqueue(
    args: string[],
    timeout: number | undefined,
    key: string | null,
  ): Promise<string> {
    const queue = RequestQueueGetInstance();
    return queue.execute(
      key,
      (signal) => this.runCommand(args, signal),
      timeout,
    );
  }

  private runCommand(args: string[], signal: AbortSignal): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let killTimer: NodeJS.Timeout | null = null;
      const clearKillTimer = (): void => {
        if (killTimer) {
          clearTimeout(killTimer);
          killTimer = null;
        }
      };
      const child = childProcess.execFile(
        "kubectl",
        args,
        {
          timeout: 0, // We handle timeout via AbortSignal
          // Raw `kubectl get -o json` output is buffered uncompressed before
          // in-process compression; large clusters can exceed the default.
          maxBuffer: 1024 * 1024 * 64,
        },
        (error, stdout) => {
          clearKillTimer();
          if (error) {
            // If the error is due to abort, reject with a clear message
            if (signal.aborted) {
              reject(
                new Error(signal.reason?.message || "Request was cancelled"),
              );
            } else {
              reject(error);
            }
          } else {
            resolve(stdout);
          }
        },
      );

      child.once("exit", clearKillTimer);

      const killChild = (): void => {
        child.kill("SIGTERM");
        // A kubectl blocked on API I/O can ignore SIGTERM; escalate so the
        // child cannot outlive its released queue slot indefinitely.
        killTimer = setTimeout(() => {
          killTimer = null;
          child.kill("SIGKILL");
        }, KUBECTL_KILL_GRACE_MS);
        killTimer.unref?.();
      };

      // Listen for abort signal to kill the child process
      if (signal.aborted) {
        killChild();
      } else {
        signal.addEventListener("abort", killChild, { once: true });
      }
    });
  }
}

// Singleton instance
let instance: KubeCtlExecutor | null = null;

export function KubeCtlExecutorGetInstance(): KubeCtlExecutor {
  if (!instance) {
    instance = new KubeCtlExecutor();
  }
  return instance;
}

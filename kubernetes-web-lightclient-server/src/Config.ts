import { ConfigBase } from "@devopsplaybook.io/common-utils";
import * as fse from "fs-extra";
import { isIP } from "net";
import path from "path";
import { OTelLogger } from "./OTelContext";

const logger = OTelLogger().createModuleLogger("config");

const TRUST_PROXY_NAMED_RANGES = ["loopback", "linklocal", "uniquelocal"];

function IsValidTrustedProxyEntry(entry: string): boolean {
  if (TRUST_PROXY_NAMED_RANGES.includes(entry)) {
    return true;
  }
  const [address, prefix] = entry.split("/");
  const family = isIP(address);
  if (!family) {
    return false;
  }
  if (prefix === undefined) {
    return true;
  }
  if (!/^\d{1,3}$/.test(prefix)) {
    return false;
  }
  const prefixLength = parseInt(prefix, 10);
  return family === 4
    ? prefixLength >= 0 && prefixLength <= 32
    : prefixLength >= 0 && prefixLength <= 128;
}

/**
 * Interpret the TRUST_PROXY setting for Fastify's `trustProxy` option.
 *
 * - `""`, `"false"`, `"0"`, `"no"`, `"off"` and invalid values → `false`
 *   (fail closed: `req.ip` stays the socket peer).
 * - `"true"`, `"yes"`, `"on"` → `true` (trust every hop; only safe when the
 *   pod is reachable exclusively through the proxy).
 * - a comma-separated list of IPs, CIDRs or named ranges
 *   (`loopback`, `linklocal`, `uniquelocal`) → trusted-proxy list; only the
 *   listed immediate peers may set `X-Forwarded-For`.
 *
 * Numeric hop counts are rejected (fail closed): this Fastify build refuses
 * hop-count-only trust because it cannot validate the immediate peer against
 * X-Forwarded-* spoofing, so a CIDR list is required instead. Fastify reads
 * `trustProxy` only at startup, so a change requires a restart.
 */
export function ParseTrustProxySetting(value: unknown): boolean | string {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "") {
      return false;
    }
    if (normalized === "true" || normalized === "yes" || normalized === "on") {
      return true;
    }
    if (
      normalized === "false" ||
      normalized === "0" ||
      normalized === "no" ||
      normalized === "off"
    ) {
      return false;
    }
    const entries = normalized
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "");
    if (entries.length > 0 && entries.every(IsValidTrustedProxyEntry)) {
      return entries.join(",");
    }
  }
  return false;
}

export class Config extends ConfigBase {
  // Project-specific fields
  public APPLICATION_TITLE = "";
  public STATS_FETCH_FREQUENCY = 60;
  public STATS_IDLE_FETCH_FREQUENCY = 300;
  public STATS_RETENTION = 60 * 60 * 24;
  public POD_RESOURCES_FETCH_FREQUENCY = 30 * 60;
  public CACHE_TTL = 30000;
  // Maximum age, in milliseconds, a cached listing is still served (as
  // `stale` while revalidating). Older entries answer `expired` with no data.
  public CACHE_MAX_AGE = 3600000;
  public REQUEST_QUEUE_CONCURRENCY = 2;
  public REQUEST_TIMEOUT = 20000;
  public REQUEST_QUEUE_MAX_LENGTH = 20;
  public ALLOWED_DELETABLE_OBJECTS = "pod";

  // Trusted proxy peers ahead of the app (Fastify `trustProxy`). Empty/false
  // keeps `req.ip` as the socket peer; `true` or an IP/CIDR list makes rate
  // limiting and audit use the client IP from X-Forwarded-For.
  public TRUST_PROXY: string | boolean = "";

  // LLM Recommendations
  public LLM_RECOMMENDATIONS_ENABLED = false;
  public LLM_API_KEY = "";
  public LLM_API_URL = "https://api.deepseek.com/chat/completions";
  public LLM_MODEL = "deepseek-chat";
  public LLM_RECOMMENDATIONS_CRON = "0 8 * * 1";
  // The recommendation prompt is aggregated and capped; pod names are only
  // sent to the LLM provider when explicitly enabled.
  public LLM_RECOMMENDATION_INCLUDE_POD_NAMES = false;
  public LLM_RECOMMENDATION_TOP_N = 20;
  public LLM_RECOMMENDATION_MAX_SUMMARY_CHARS = 12000;
  // Outbound timeout for the LLM chat completion, in milliseconds. `0`
  // disables the timeout (the client default is used).
  public LLM_REQUEST_TIMEOUT_MS = 60000;

  // Notifications
  public NOTIFICATIONS_API = "";
  public NOTIFICATIONS_TOKEN = "";

  // Session policy: a token lives 30 days and the absolute session (from the
  // first login) is capped at 90 days. Both fields are inherited from
  // ConfigBase; they are re-declared here and re-registered below so the
  // values also survive a common-utils downgrade (whose ConfigBase captured
  // its 1-hour default in the base constructor).
  public JWT_VALIDITY_DURATION = 2592000;
  public JWT_SESSION_MAX_DURATION = 7776000;

  constructor() {
    super("kubernetes-web-lightclient-server");

    // Override VERSION with this server's own package.json. The override is
    // applied only when the resolved file is actually the server package, so
    // a container where the path resolves to another package.json (e.g. the
    // repository root) cannot report a foreign version.
    try {
      const pkg = fse.readJsonSync(path.resolve(__dirname, "../package.json"));
      if (
        pkg &&
        pkg.name === "kubernetes-web-lightclient-server" &&
        pkg.version
      ) {
        this.VERSION = pkg.version;
      }
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (e) {
      // fallback to default "1"
    }

    // Register project-specific fields so reload() processes them
    this.addConfigField({ field: "APPLICATION_TITLE" });
    this.addConfigField({ field: "STATS_FETCH_FREQUENCY" });
    this.addConfigField({ field: "STATS_IDLE_FETCH_FREQUENCY" });
    this.addConfigField({ field: "STATS_RETENTION" });
    this.addConfigField({ field: "POD_RESOURCES_FETCH_FREQUENCY" });
    this.addConfigField({ field: "CACHE_TTL" });
    this.addConfigField({ field: "CACHE_MAX_AGE" });
    this.addConfigField({ field: "REQUEST_QUEUE_CONCURRENCY" });
    this.addConfigField({ field: "REQUEST_TIMEOUT" });
    this.addConfigField({ field: "REQUEST_QUEUE_MAX_LENGTH" });
    this.addConfigField({ field: "ALLOWED_DELETABLE_OBJECTS" });
    this.addConfigField({ field: "TRUST_PROXY" });
    this.addConfigField({ field: "LLM_RECOMMENDATIONS_ENABLED" });
    this.addConfigField({ field: "LLM_API_KEY", sensitive: true });
    this.addConfigField({ field: "LLM_API_URL" });
    this.addConfigField({ field: "LLM_MODEL" });
    this.addConfigField({ field: "LLM_RECOMMENDATIONS_CRON" });
    this.addConfigField({ field: "LLM_RECOMMENDATION_INCLUDE_POD_NAMES" });
    this.addConfigField({ field: "LLM_RECOMMENDATION_TOP_N" });
    this.addConfigField({ field: "LLM_RECOMMENDATION_MAX_SUMMARY_CHARS" });
    this.addConfigField({ field: "LLM_REQUEST_TIMEOUT_MS" });
    this.addConfigField({ field: "NOTIFICATIONS_API" });
    this.addConfigField({ field: "NOTIFICATIONS_TOKEN", sensitive: true });
    this.addConfigField({ field: "JWT_VALIDITY_DURATION" });
    this.addConfigField({ field: "JWT_SESSION_MAX_DURATION" });
  }

  public async reload(): Promise<void> {
    await super.reload((message: string) => logger.info(message));
  }
}

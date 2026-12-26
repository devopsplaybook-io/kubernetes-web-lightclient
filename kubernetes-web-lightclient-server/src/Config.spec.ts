jest.mock("./OTelContext", () => ({
  OTelLogger: () => ({
    createModuleLogger: () => ({
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  }),
}));

import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";
import {
  AuthSessionPolicyCheck,
  AuthSessionPolicyLog,
  ConfigBase,
} from "@devopsplaybook.io/common-utils";
import { Config, ParseTrustProxySetting } from "./Config";

describe("session configuration", () => {
  const ENV_KEYS = ["JWT_VALIDITY_DURATION", "JWT_SESSION_MAX_DURATION"];
  const savedEnv: Record<string, string | undefined> = {};
  let tmpDir: string;

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "k8s-web-config-"));
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    fs.removeSync(tmpDir);
  });

  function newConfig(): Config {
    const config = new Config();
    config.CONFIG_FILE = path.join(tmpDir, "config.json");
    return config;
  }

  test("reload keeps the 30-day validity and 90-day cap", async () => {
    const config = newConfig();
    await config.reload();

    expect(config.JWT_VALIDITY_DURATION).toBe(2592000);
    expect(config.JWT_SESSION_MAX_DURATION).toBe(7776000);
  });

  test("reload does not restore a library default after the values were used", async () => {
    const config = newConfig();
    await config.reload();
    await config.reload();

    expect(config.JWT_VALIDITY_DURATION).toBe(2592000);
    expect(config.JWT_SESSION_MAX_DURATION).toBe(7776000);
  });

  test("environment values override the defaults", async () => {
    process.env.JWT_VALIDITY_DURATION = "3600";
    process.env.JWT_SESSION_MAX_DURATION = "7200";
    const config = newConfig();
    await config.reload();

    expect(config.JWT_VALIDITY_DURATION).toBe(3600);
    expect(config.JWT_SESSION_MAX_DURATION).toBe(7200);
  });

  test("matches the documented session policy", async () => {
    const config = newConfig();
    await config.reload();

    const result = AuthSessionPolicyCheck(config, {
      app: "kubernetes-web-lightclient",
    });
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  test("logs the effective session values and the policy line at startup", async () => {
    const config = newConfig();
    const lines: string[] = [];
    await ConfigBase.prototype.reload.call(config, (message: string) =>
      lines.push(message),
    );
    AuthSessionPolicyLog(config, {
      app: "kubernetes-web-lightclient",
      logger: (message: string) => lines.push(message),
    });

    expect(lines).toContain(
      "Configuration Value: JWT_VALIDITY_DURATION: 2592000 (from defaults)",
    );
    expect(lines).toContain(
      "Configuration Value: JWT_SESSION_MAX_DURATION: 7776000 (from defaults)",
    );
    expect(lines).toContain(
      "Auth session policy: app=kubernetes-web-lightclient validity=2592000s cap=7776000s renewal=sliding status=ok",
    );
  });

  test("reports an error line when the validity is below the minimum", async () => {
    process.env.JWT_VALIDITY_DURATION = "60";
    const config = newConfig();
    const lines: string[] = [];
    await ConfigBase.prototype.reload.call(config, (message: string) =>
      lines.push(message),
    );
    AuthSessionPolicyLog(config, {
      app: "kubernetes-web-lightclient",
      logger: (message: string) => lines.push(message),
    });

    expect(lines).toContain(
      "Auth session policy error: JWT_VALIDITY_DURATION 60s is below the 3600s minimum; declare an explicit exception for a deliberately short session",
    );
  });
});

describe("proxy and LLM recommendation configuration", () => {
  const ENV_KEYS = [
    "TRUST_PROXY",
    "LLM_RECOMMENDATION_INCLUDE_POD_NAMES",
    "LLM_RECOMMENDATION_TOP_N",
    "LLM_RECOMMENDATION_MAX_SUMMARY_CHARS",
    "LLM_REQUEST_TIMEOUT_MS",
  ];
  const savedEnv: Record<string, string | undefined> = {};
  let tmpDir: string;

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "k8s-web-config-proxy-"));
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    fs.removeSync(tmpDir);
  });

  function newConfig(): Config {
    const config = new Config();
    config.CONFIG_FILE = path.join(tmpDir, "config.json");
    return config;
  }

  describe("ParseTrustProxySetting", () => {
    test("fails closed by default and for invalid values", () => {
      expect(ParseTrustProxySetting("")).toBe(false);
      expect(ParseTrustProxySetting(undefined)).toBe(false);
      expect(ParseTrustProxySetting("false")).toBe(false);
      expect(ParseTrustProxySetting("0")).toBe(false);
      expect(ParseTrustProxySetting("no")).toBe(false);
      expect(ParseTrustProxySetting("not-an-address")).toBe(false);
      expect(ParseTrustProxySetting("999.1.1.1")).toBe(false);
    });

    test("accepts the trusting booleans", () => {
      expect(ParseTrustProxySetting(true)).toBe(true);
      expect(ParseTrustProxySetting("true")).toBe(true);
      expect(ParseTrustProxySetting("yes")).toBe(true);
      expect(ParseTrustProxySetting("on")).toBe(true);
    });

    test("accepts a trusted-proxy IP/CIDR list and named ranges", () => {
      expect(ParseTrustProxySetting("10.0.0.0/8,192.168.1.1")).toBe(
        "10.0.0.0/8,192.168.1.1",
      );
      expect(ParseTrustProxySetting("loopback")).toBe("loopback");
      expect(ParseTrustProxySetting("fd00::/8")).toBe("fd00::/8");
    });

    test("rejects numeric hop counts (this Fastify build fails closed on them)", () => {
      expect(ParseTrustProxySetting("2")).toBe(false);
      expect(ParseTrustProxySetting(2)).toBe(false);
    });
  });

  test("TRUST_PROXY defaults to disabled", async () => {
    const config = newConfig();
    await config.reload();
    expect(config.TRUST_PROXY).toBe("");
    expect(ParseTrustProxySetting(config.TRUST_PROXY)).toBe(false);
  });

  test("TRUST_PROXY reads a trusted-proxy list from the environment", async () => {
    process.env.TRUST_PROXY = "10.0.0.0/8";
    const config = newConfig();
    await config.reload();
    expect(ParseTrustProxySetting(config.TRUST_PROXY)).toBe("10.0.0.0/8");
  });

  test("LLM recommendation privacy defaults are capped and hide pod names", async () => {
    const config = newConfig();
    await config.reload();
    expect(config.LLM_RECOMMENDATION_INCLUDE_POD_NAMES).toBe(false);
    expect(config.LLM_RECOMMENDATION_TOP_N).toBe(20);
    expect(config.LLM_RECOMMENDATION_MAX_SUMMARY_CHARS).toBe(12000);
  });

  test("LLM recommendation settings can be overridden from the environment", async () => {
    process.env.LLM_RECOMMENDATION_INCLUDE_POD_NAMES = "true";
    process.env.LLM_RECOMMENDATION_TOP_N = "5";
    process.env.LLM_RECOMMENDATION_MAX_SUMMARY_CHARS = "2000";
    const config = newConfig();
    await config.reload();
    expect(config.LLM_RECOMMENDATION_INCLUDE_POD_NAMES).toBe(true);
    expect(config.LLM_RECOMMENDATION_TOP_N).toBe(5);
    expect(config.LLM_RECOMMENDATION_MAX_SUMMARY_CHARS).toBe(2000);
  });

  test("LLM_REQUEST_TIMEOUT_MS defaults to 60000 and can be overridden", async () => {
    const config = newConfig();
    await config.reload();
    expect(config.LLM_REQUEST_TIMEOUT_MS).toBe(60000);

    process.env.LLM_REQUEST_TIMEOUT_MS = "5000";
    const overridden = newConfig();
    await overridden.reload();
    expect(overridden.LLM_REQUEST_TIMEOUT_MS).toBe(5000);
  });
});

describe("stats polling configuration", () => {
  const ENV_KEYS = ["STATS_IDLE_FETCH_FREQUENCY"];
  const savedEnv: Record<string, string | undefined> = {};
  let tmpDir: string;

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "k8s-web-config-stats-"));
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    fs.removeSync(tmpDir);
  });

  function newConfig(): Config {
    const config = new Config();
    config.CONFIG_FILE = path.join(tmpDir, "config.json");
    return config;
  }

  test("STATS_IDLE_FETCH_FREQUENCY defaults to 300 seconds", async () => {
    const config = newConfig();
    await config.reload();
    expect(config.STATS_IDLE_FETCH_FREQUENCY).toBe(300);
  });

  test("STATS_IDLE_FETCH_FREQUENCY reads the environment", async () => {
    process.env.STATS_IDLE_FETCH_FREQUENCY = "120";
    const config = newConfig();
    await config.reload();
    expect(config.STATS_IDLE_FETCH_FREQUENCY).toBe(120);
  });
});

describe("cache configuration", () => {
  const ENV_KEYS = ["CACHE_TTL", "CACHE_MAX_AGE"];
  const savedEnv: Record<string, string | undefined> = {};
  let tmpDir: string;

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "k8s-web-config-cache-"));
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    fs.removeSync(tmpDir);
  });

  function newConfig(): Config {
    const config = new Config();
    config.CONFIG_FILE = path.join(tmpDir, "config.json");
    return config;
  }

  test("defaults to a 30 s TTL and a 1 h maximum served age", async () => {
    const config = newConfig();
    await config.reload();
    expect(config.CACHE_TTL).toBe(30000);
    expect(config.CACHE_MAX_AGE).toBe(3600000);
  });

  test("reads CACHE_MAX_AGE from the environment", async () => {
    process.env.CACHE_MAX_AGE = "7200000";
    const config = newConfig();
    await config.reload();
    expect(config.CACHE_MAX_AGE).toBe(7200000);
  });
});

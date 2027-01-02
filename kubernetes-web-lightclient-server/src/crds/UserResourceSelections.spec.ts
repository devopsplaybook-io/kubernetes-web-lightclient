// In-file counting uuid mock: the repo's global uuid mock
// (src/test-utils/uuid-mock.ts) returns a fixed value, which would collide
// user ids across this spec. This mock overrides it for this file only.
jest.mock("uuid", () => {
  let counter = 0;
  return { v4: () => `mock-uuid-${++counter}` };
});

import * as nodeFs from "fs";
import * as os from "os";
import * as path from "path";
import { StandardLogger, StandardTracer } from "@devopsplaybook.io/otel-utils";
import {
  DbUtilsExecSQL,
  DbUtilsGetDatabase,
  DbUtilsInit,
  DbUtilsQuerySQL,
  DbUtilsSetOTel,
} from "@devopsplaybook.io/common-utils";
import { Config } from "../Config";
import {
  IsValidUserId,
  ListPreference,
  UserSelectionLoad,
  UserSelectionSave,
  UserSelectionsDataInit,
  ValidateListPreferences,
} from "./UserResourceSelections";
import { CrdScannerGetBuiltinResources } from "./CrdScanner";

const mockSpan = {
  setAttribute: jest.fn(),
  end: jest.fn(),
};

jest.mock("../OTelContext", () => ({
  OTelTracer: () => ({
    startSpan: () => mockSpan,
  }),
  OTelMeter: () => ({
    createObservableGauge: jest.fn(),
  }),
  OTelLogger: () => ({
    createModuleLogger: () => ({
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    }),
  }),
}));

const mockTracer = {
  startSpan: jest.fn(() => ({
    end: jest.fn(),
    addEvent: jest.fn(),
    setAttributes: jest.fn(),
    setStatus: jest.fn(),
  })),
} as unknown as StandardTracer;

const mockModuleLogger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};
const mockStandardLogger = {
  createModuleLogger: jest.fn(() => mockModuleLogger),
} as unknown as StandardLogger;

let baseDir: string;
let dataDir: string;
let config: Config;

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";

function selectionsFilePath(userId: string): string {
  return path.join(dataDir, `user-selections-${userId}.json`);
}

function closeCurrentDb(): void {
  const db = DbUtilsGetDatabase() as unknown as
    | { close: () => void }
    | undefined;
  try {
    db?.close();
  } catch {
    // already closed
  }
}

beforeEach(async () => {
  jest.clearAllMocks();
  baseDir = nodeFs.mkdtempSync(path.join(os.tmpdir(), "user-selections-"));
  dataDir = path.join(baseDir, "data");
  nodeFs.mkdirSync(dataDir, { recursive: true });

  DbUtilsSetOTel(mockTracer, mockStandardLogger);

  // Boots a fresh instance against the real sql/ directory: this both
  // initializes the schema and proves init-0004.sql applies cleanly.
  await DbUtilsInit(
    undefined as never,
    { DATABASE_TYPE: "sqlite", DATA_DIR: dataDir } as never,
    path.resolve(__dirname, "../../sql"),
  );

  config = { DATA_DIR: dataDir } as unknown as Config;
});

afterEach(async () => {
  closeCurrentDb();
  nodeFs.rmSync(baseDir, { recursive: true, force: true });
});

describe("UserResourceSelections", () => {
  test("save then load round-trips the selected ids", async () => {
    await UserSelectionSave(undefined as never, config, USER_A, [
      "pod",
      "node",
    ]);

    const selections = await UserSelectionLoad(
      undefined as never,
      config,
      USER_A,
    );

    expect(selections.selectedIds).toEqual(["pod", "node"]);
    expect(typeof selections.updatedAt).toBe("string");
  });

  test("load for an unknown user returns built-in defaults and persists them", async () => {
    const selections = await UserSelectionLoad(
      undefined as never,
      config,
      USER_A,
    );

    expect(selections.selectedIds).toEqual(CrdScannerGetBuiltinResources());

    const rows = await DbUtilsQuerySQL(
      undefined as never,
      "SELECT selectedIds FROM users_resource_selections WHERE userId = ?",
      [USER_A],
    );
    expect(rows.length).toBe(1);
    expect(JSON.parse(rows[0].selectedIds)).toEqual(
      CrdScannerGetBuiltinResources(),
    );

    // Second load reads the persisted row and returns the same defaults
    const second = await UserSelectionLoad(undefined as never, config, USER_A);
    expect(second.selectedIds).toEqual(CrdScannerGetBuiltinResources());
  });

  test("two users have independent selections", async () => {
    await UserSelectionSave(undefined as never, config, USER_A, ["pod"]);
    await UserSelectionSave(undefined as never, config, USER_B, ["node"]);

    const a = await UserSelectionLoad(undefined as never, config, USER_A);
    const b = await UserSelectionLoad(undefined as never, config, USER_B);

    expect(a.selectedIds).toEqual(["pod"]);
    expect(b.selectedIds).toEqual(["node"]);
  });

  test("an explicit empty selection is persisted and returned as empty", async () => {
    await UserSelectionSave(undefined as never, config, USER_A, []);

    const selections = await UserSelectionLoad(
      undefined as never,
      config,
      USER_A,
    );

    expect(selections.selectedIds).toEqual([]);
  });

  test("a second save replaces the ids and bumps dateUpdated", async () => {
    await UserSelectionSave(undefined as never, config, USER_A, ["pod"]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await UserSelectionSave(undefined as never, config, USER_A, [
      "secret",
      "node",
    ]);

    const rows = await DbUtilsQuerySQL(
      undefined as never,
      "SELECT selectedIds, dateCreated, dateUpdated FROM users_resource_selections WHERE userId = ?",
      [USER_A],
    );
    expect(rows.length).toBe(1);
    expect(JSON.parse(rows[0].selectedIds)).toEqual(["secret", "node"]);
    expect(rows[0].dateUpdated >= rows[0].dateCreated).toBe(true);
  });

  test("load falls back to defaults when stored selections are malformed", async () => {
    const now = new Date().toISOString();
    DbUtilsExecSQL(
      undefined as never,
      `INSERT INTO users_resource_selections (userId, selectedIds, dateCreated, dateUpdated)
       VALUES (?, ?, ?, ?)`,
      [USER_A, "{not json", now, now],
    );

    const selections = await UserSelectionLoad(
      undefined as never,
      config,
      USER_A,
    );

    expect(selections.selectedIds).toEqual(CrdScannerGetBuiltinResources());
  });

  test("UserSelectionsDataInit imports legacy files for users without a row", async () => {
    nodeFs.writeFileSync(
      selectionsFilePath(USER_A),
      JSON.stringify({ selectedIds: ["pod", "node"] }),
    );
    nodeFs.writeFileSync(
      selectionsFilePath(USER_B),
      "{corrupted json",
    );
    nodeFs.writeFileSync(
      path.join(dataDir, "user-selections-notanid.json"),
      JSON.stringify({ selectedIds: ["pod"] }),
    );

    await UserSelectionsDataInit(config);

    const a = await UserSelectionLoad(undefined as never, config, USER_A);
    expect(a.selectedIds).toEqual(["pod", "node"]);

    // Malformed and invalid-named files are skipped without throwing: user B
    // has no row, so a load inserts the defaults
    const b = await UserSelectionLoad(undefined as never, config, USER_B);
    expect(b.selectedIds).toEqual(CrdScannerGetBuiltinResources());

    // Files are left in place
    expect(nodeFs.existsSync(selectionsFilePath(USER_A))).toBe(true);
    expect(nodeFs.existsSync(selectionsFilePath(USER_B))).toBe(true);

    // Second run is a no-op (existing rows are kept)
    await UserSelectionSave(undefined as never, config, USER_A, ["secret"]);
    await UserSelectionsDataInit(config);
    const aAfter = await UserSelectionLoad(undefined as never, config, USER_A);
    expect(aAfter.selectedIds).toEqual(["secret"]);
  });

  test("UserSelectionsDataInit keeps the database row when a legacy file exists", async () => {
    await UserSelectionSave(undefined as never, config, USER_A, ["secret"]);
    nodeFs.writeFileSync(
      selectionsFilePath(USER_A),
      JSON.stringify({ selectedIds: ["pod"] }),
    );

    await UserSelectionsDataInit(config);

    const a = await UserSelectionLoad(undefined as never, config, USER_A);
    expect(a.selectedIds).toEqual(["secret"]);
  });

  test("UserSelectionsDataInit creates a missing DATA_DIR before reading it", async () => {
    const missingDir = path.join(baseDir, "missing", "data");
    const missingConfig = { DATA_DIR: missingDir } as unknown as Config;

    await expect(
      UserSelectionsDataInit(missingConfig),
    ).resolves.toBeUndefined();
    expect(nodeFs.existsSync(missingDir)).toBe(true);
  });

  test("IsValidUserId rejects non-UUID and non-string values", () => {
    expect(IsValidUserId(USER_A)).toBe(true);
    expect(IsValidUserId("not-an-id")).toBe(false);
    expect(IsValidUserId("11111111-1111-1111-1111-11111111111g")).toBe(false);
    expect(IsValidUserId(undefined as unknown as string)).toBe(false);
    expect(IsValidUserId(12345 as unknown as string)).toBe(false);
  });

  test("save then load round-trips the list preferences", async () => {
    const preferences: Record<string, ListPreference> = {
      pod: { sortBy: "restarts", sortDir: "desc", filters: ["not-ready"] },
      node: { sortBy: "name" },
    };
    await UserSelectionSave(
      undefined as never,
      config,
      USER_A,
      ["pod"],
      preferences,
    );

    const selections = await UserSelectionLoad(undefined as never, config, USER_A);

    expect(selections.selectedIds).toEqual(["pod"]);
    expect(selections.listPreferences).toEqual(preferences);
  });

  test("a selectedIds-only save preserves the stored list preferences", async () => {
    await UserSelectionSave(
      undefined as never,
      config,
      USER_A,
      ["pod"],
      { pod: { sortBy: "age", sortDir: "asc" } },
    );

    await UserSelectionSave(undefined as never, config, USER_A, ["node"]);

    const selections = await UserSelectionLoad(undefined as never, config, USER_A);
    expect(selections.selectedIds).toEqual(["node"]);
    expect(selections.listPreferences).toEqual({
      pod: { sortBy: "age", sortDir: "asc" },
    });
  });

  test("a preferences-only save preserves the stored selected ids", async () => {
    await UserSelectionSave(undefined as never, config, USER_A, ["pod", "node"]);

    await UserSelectionSave(
      undefined as never,
      config,
      USER_A,
      undefined,
      { pod: { filters: ["restarts"] } },
    );

    const selections = await UserSelectionLoad(undefined as never, config, USER_A);
    expect(selections.selectedIds).toEqual(["pod", "node"]);
    expect(selections.listPreferences).toEqual({
      pod: { filters: ["restarts"] },
    });
  });

  test("a preferences-only save creates the row with defaults selected on load", async () => {
    await UserSelectionSave(
      undefined as never,
      config,
      USER_A,
      undefined,
      { pod: { sortBy: "name" } },
    );

    const selections = await UserSelectionLoad(undefined as never, config, USER_A);

    expect(selections.selectedIds).toEqual(CrdScannerGetBuiltinResources());
    expect(selections.listPreferences).toEqual({ pod: { sortBy: "name" } });
  });

  test("loading corrupt listPreferences JSON returns null without throwing", async () => {
    await UserSelectionSave(undefined as never, config, USER_A, ["pod"]);
    DbUtilsExecSQL(
      undefined as never,
      "UPDATE users_resource_selections SET listPreferences = ? WHERE userId = ?",
      ["{corrupted json", USER_A],
    );

    const selections = await UserSelectionLoad(undefined as never, config, USER_A);

    expect(selections.selectedIds).toEqual(["pod"]);
    expect(selections.listPreferences).toBeNull();
  });

  test("loading a non-object listPreferences value returns null without throwing", async () => {
    await UserSelectionSave(undefined as never, config, USER_A, ["pod"]);
    DbUtilsExecSQL(
      undefined as never,
      "UPDATE users_resource_selections SET listPreferences = ? WHERE userId = ?",
      ["[1,2,3]", USER_A],
    );

    const selections = await UserSelectionLoad(undefined as never, config, USER_A);

    expect(selections.listPreferences).toBeNull();
  });

  test("ValidateListPreferences accepts valid payloads including an empty object", () => {
    expect(ValidateListPreferences({})).toEqual({});
    expect(
      ValidateListPreferences({
        pod: { sortBy: "restarts", sortDir: "desc", filters: ["not-ready"] },
        node: {},
      }),
    ).toEqual({
      pod: { sortBy: "restarts", sortDir: "desc", filters: ["not-ready"] },
      node: {},
    });
    expect(ValidateListPreferences(undefined)).toBeNull();
    expect(ValidateListPreferences(null)).toBeNull();
  });

  test("ValidateListPreferences rejects malformed payloads", () => {
    // Not an object
    expect(ValidateListPreferences("pod")).toBeNull();
    expect(ValidateListPreferences([["pod"]])).toBeNull();
    expect(ValidateListPreferences(42)).toBeNull();
    // Per-preference shape
    expect(ValidateListPreferences({ pod: "name" })).toBeNull();
    expect(ValidateListPreferences({ pod: null })).toBeNull();
    expect(ValidateListPreferences({ pod: [] })).toBeNull();
    expect(ValidateListPreferences({ pod: { sortBy: 42 } })).toBeNull();
    expect(ValidateListPreferences({ pod: { sortBy: "" } })).toBeNull();
    expect(ValidateListPreferences({ pod: { sortDir: "up" } })).toBeNull();
    expect(ValidateListPreferences({ pod: { filters: "not-ready" } })).toBeNull();
    expect(ValidateListPreferences({ pod: { filters: [42] } })).toBeNull();
    expect(ValidateListPreferences({ pod: { filters: [""] } })).toBeNull();
    // Unknown fields are dropped, not rejected
    expect(ValidateListPreferences({ pod: { unknown: true } })).toEqual({
      pod: {},
    });
  });

  test("ValidateListPreferences enforces size bounds", () => {
    const tooManyTypes: Record<string, ListPreference> = {};
    for (let i = 0; i < 101; i++) {
      tooManyTypes[`type-${i}`] = { sortBy: "name" };
    }
    expect(ValidateListPreferences(tooManyTypes)).toBeNull();
    expect(
      ValidateListPreferences({ pod: { sortBy: "a".repeat(65) } }),
    ).toBeNull();
    expect(
      ValidateListPreferences({ pod: { filters: Array(17).fill("f") } }),
    ).toBeNull();
    expect(
      ValidateListPreferences({ pod: { filters: ["f".repeat(33)] } }),
    ).toBeNull();
    const oversized: Record<string, ListPreference> = {};
    for (let i = 0; i < 100; i++) {
      oversized[`type-${i}`] = {
        sortBy: "a".repeat(64),
        filters: Array(16).fill("f".repeat(32)),
      };
    }
    expect(ValidateListPreferences(oversized)).toBeNull();
  });
});

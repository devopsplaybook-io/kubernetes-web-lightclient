jest.mock("@devopsplaybook.io/common-utils", () => ({
  AuthHasScope: jest.fn(),
}));

import { AuthHasScope } from "@devopsplaybook.io/common-utils";
import {
  RequireAdmin,
  RequireScope,
  RequireScopeForUser,
  ScopeForKubectlCommand,
} from "./Authorization";

const authHasScopeMock = AuthHasScope as unknown as jest.Mock;

describe("RequireScope", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("returns true when the scope guard succeeds", async () => {
    authHasScopeMock.mockResolvedValue(undefined);
    const req = {};
    const res = { sent: false, status: jest.fn() };
    await expect(RequireScope(req, res, "k8s:read")).resolves.toBe(true);
    expect(authHasScopeMock).toHaveBeenCalledWith(req, res, "k8s:read");
  });

  test("returns false when the guard already sent the response", async () => {
    const res = { sent: true, status: jest.fn() };
    authHasScopeMock.mockImplementation(async () => {
      throw new Error("Access Denied");
    });
    await expect(RequireScope({}, res, "k8s:read")).resolves.toBe(false);
  });

  test("rethrows an unexpected failure that did not send a response", async () => {
    const res = { sent: false, status: jest.fn() };
    authHasScopeMock.mockImplementation(async () => {
      throw new Error("database unavailable");
    });
    await expect(RequireScope({}, res, "k8s:read")).rejects.toThrow(
      "database unavailable",
    );
  });

  test("RequireAdmin checks the admin scope", async () => {
    authHasScopeMock.mockResolvedValue(undefined);
    const res = { sent: false };
    await expect(RequireAdmin({}, res)).resolves.toBe(true);
    expect(authHasScopeMock).toHaveBeenCalledWith({}, res, "admin");
  });
});

describe("RequireScopeForUser", () => {
  function mockRes() {
    const res = { status: jest.fn(), send: jest.fn() };
    res.status.mockReturnValue(res);
    return res;
  }

  test("allows an admin regardless of scopes", () => {
    const res = mockRes();
    expect(
      RequireScopeForUser({ role: "admin", scopes: [] }, res, "stats:read"),
    ).toBe(true);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.send).not.toHaveBeenCalled();
  });

  test("allows a user holding the scope", () => {
    const res = mockRes();
    expect(
      RequireScopeForUser(
        { role: "user", scopes: ["stats:read"] },
        res,
        "stats:read",
      ),
    ).toBe(true);
    expect(res.status).not.toHaveBeenCalled();
  });

  test("denies a user without the scope with the exact 403 body", () => {
    const res = mockRes();
    expect(
      RequireScopeForUser(
        { role: "user", scopes: ["k8s:read"] },
        res,
        "stats:read",
      ),
    ).toBe(false);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.send).toHaveBeenCalledWith({
      error: "Access Denied",
      code: "FORBIDDEN",
    });
  });

  test("writes the 401 body when there is no user", () => {
    const res = mockRes();
    expect(RequireScopeForUser(null, res, "stats:read")).toBe(false);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.send).toHaveBeenCalledWith({ error: "Unauthorized" });
  });
});

describe("ScopeForKubectlCommand", () => {
  test.each([
    ["get", "k8s:read"],
    ["describe", "k8s:read"],
    ["delete", "admin"],
    ["rollout restart", "k8s:write"],
    ["scale", "k8s:write"],
    ["create", "k8s:write"],
    ["exec", "admin"],
  ])("maps %s to %s", (command, scope) => {
    expect(ScopeForKubectlCommand(command)).toBe(scope);
  });
});

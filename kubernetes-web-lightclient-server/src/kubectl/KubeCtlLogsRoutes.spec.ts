import Fastify from "fastify";
import {
  ExtractContainerWaitingReason,
  IsExpectedLogsUserError,
  KubeCtlLogsRoutes,
} from "./KubeCtlLogsRoutes";

const mockSpan = {
  setAttribute: jest.fn(),
  end: jest.fn(),
};

jest.mock("../OTelContext", () => {
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  return {
    OTelTracer: () => ({
      startSpan: () => mockSpan,
    }),
    OTelLogger: () => ({
      createModuleLogger: () => logger,
    }),
  };
});

import { OTelLogger } from "../OTelContext";

const mockLogger = OTelLogger().createModuleLogger("test") as unknown as {
  error: jest.Mock;
  warn: jest.Mock;
};

const mockExecuteCommand = jest.fn();

jest.mock("./KubeCtlExecutor", () => ({
  KubeCtlExecutorGetInstance: () => ({
    executeCommand: mockExecuteCommand,
    executeGetRequest: jest.fn(),
  }),
  IsKubeObjectNotFoundError: (error: unknown) =>
    String((error as { stderr?: unknown })?.stderr ?? "").includes("(NotFound)"),
}));

jest.mock("@devopsplaybook.io/common-utils", () => ({
  AuthGetLiveUser: jest.fn(),
  AuthHasScope: jest.fn(async () => {}),
}));

import { AuthGetLiveUser } from "@devopsplaybook.io/common-utils";

const authMock = AuthGetLiveUser as unknown as jest.Mock;

const INJECTION_PAYLOADS = [
  "pod\nid",
  "pod;id${IFS}-u",
  "pod$(touch${IFS}/tmp/pwned)",
  "pod`id`",
  "pod|id",
  "pod&id",
  "pod id",
];

function buildApp(): ReturnType<typeof Fastify> {
  const app = Fastify();
  const routes = new KubeCtlLogsRoutes();
  app.register(routes.getRoutes.bind(routes), { prefix: "/api/kubectl/logs" });
  return app;
}

describe("KubeCtlLogsRoutes", () => {
  let app: ReturnType<typeof Fastify>;

  beforeEach(async () => {
    jest.clearAllMocks();
    authMock.mockResolvedValue({ id: "11111111-1111-4111-8111-111111111111" });
    mockExecuteCommand.mockResolvedValue("COMPRESSED_LOGS");
    app = buildApp();
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  test("rejects a request without a body with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/kubectl/logs/",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: "invalid namespace undefined",
      field: "namespace",
    });
    expect(mockExecuteCommand).not.toHaveBeenCalled();
  });

  test("rejects unauthenticated requests with 401", async () => {
    authMock.mockResolvedValue(null);
    const res = await app.inject({
      method: "POST",
      url: "/api/kubectl/logs/",
      payload: { namespace: "default", pod: "my-pod" },
    });
    expect(res.statusCode).toBe(401);
    expect(mockExecuteCommand).not.toHaveBeenCalled();
  });

  test.each(INJECTION_PAYLOADS)(
    "rejects pod injection payload %j with 400",
    async (payload) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/kubectl/logs/",
        payload: { namespace: "default", pod: payload },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().field).toBe("pod");
      expect(res.json().error).toContain("invalid pod name");
      expect(mockExecuteCommand).not.toHaveBeenCalled();
    },
  );

  test.each(INJECTION_PAYLOADS)(
    "rejects namespace injection payload %j with 400",
    async (payload) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/kubectl/logs/",
        payload: { namespace: payload, pod: "my-pod" },
      });
      expect(res.statusCode).toBe(400);
      expect(mockExecuteCommand).not.toHaveBeenCalled();
    },
  );

  test.each(INJECTION_PAYLOADS)(
    "rejects argument injection payload %j with 400",
    async (payload) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/kubectl/logs/",
        payload: { namespace: "default", pod: "my-pod", argument: payload },
      });
      expect(res.statusCode).toBe(400);
      expect(mockExecuteCommand).not.toHaveBeenCalled();
    },
  );

  test("rejects container injection payloads with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/kubectl/logs/",
      payload: {
        namespace: "default",
        pod: "my-pod",
        container: "container$(id)",
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().field).toBe("container");
    expect(res.json().error).toContain("invalid container name");
    expect(mockExecuteCommand).not.toHaveBeenCalled();
  });

  test("executes a validated logs request with an argument vector", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/kubectl/logs/",
      payload: {
        namespace: "default",
        pod: "my-pod",
        container: "my-container",
        argument: " --since=1h --previous ",
        timestamps: true,
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ result: "COMPRESSED_LOGS" });
    expect(mockExecuteCommand).toHaveBeenCalledWith(
      [
        "logs",
        "-n",
        "default",
        "my-pod",
        "-c",
        "my-container",
        "--since=1h",
        "--previous",
        "--tail=5000",
        "--timestamps",
      ],
    );
  });

  test("executes an incremental sinceTime request with the exact argv", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/kubectl/logs/",
      payload: {
        namespace: "default",
        pod: "my-pod",
        container: "my-container",
        sinceTime: "2026-12-03T13:42:33.123Z",
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ result: "COMPRESSED_LOGS" });
    expect(mockExecuteCommand).toHaveBeenCalledWith(
      [
        "logs",
        "-n",
        "default",
        "my-pod",
        "-c",
        "my-container",
        "--since-time=2026-12-03T13:42:33.123Z",
        "--tail=1000",
        "--timestamps",
      ],
    );
  });

  test("rejects an invalid sinceTime with 400 and field sinceTime", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/kubectl/logs/",
      payload: { namespace: "default", pod: "my-pod", sinceTime: "yesterday" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().field).toBe("sinceTime");
    expect(mockExecuteCommand).not.toHaveBeenCalled();
  });

  test("returns 429 when the request queue is full", async () => {
    mockExecuteCommand.mockRejectedValue(
      Object.assign(new Error("Request queue is full"), {
        code: "REQUEST_QUEUE_FULL",
      }),
    );
    const res = await app.inject({
      method: "POST",
      url: "/api/kubectl/logs/",
      payload: { namespace: "default", pod: "my-pod" },
    });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({
      error: "Server is busy, please retry",
      requestId: expect.any(String),
    });
    expect(mockSpan.end).toHaveBeenCalledTimes(1);
  });

  test("recognizes expected user-side kubectl validation failures", () => {
    expect(
      IsExpectedLogsUserError(
        Object.assign(new Error("Command failed"), {
          stderr:
            "error: invalid container 'aws-ebs-csi-driver' not in pod 'ebs-csi'",
        }),
      ),
    ).toBe(true);
    expect(
      IsExpectedLogsUserError(
        new Error(
          'error: previous terminated container "app" in pod "my-pod" not found',
        ),
      ),
    ).toBe(true);
    expect(
      IsExpectedLogsUserError(new Error("kubectl failed with token=super-secret")),
    ).toBe(false);
    expect(IsExpectedLogsUserError(null)).toBe(false);
  });

  test("logs expected user-side validation failures at WARN with the same 502", async () => {
    mockExecuteCommand.mockRejectedValue(
      Object.assign(new Error("Command failed"), {
        stderr:
          "error: invalid container 'aws-ebs-csi-driver' not in pod 'ebs-csi'",
      }),
    );
    const res = await app.inject({
      method: "POST",
      url: "/api/kubectl/logs/",
      payload: { namespace: "default", pod: "my-pod" },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: "kubectl logs failed",
      requestId: expect.any(String),
    });
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining("kubectl logs failed"),
    );
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  test("returns a sanitized 502 and ends the span when the executor fails", async () => {
    mockExecuteCommand.mockRejectedValue(
      new Error("kubectl failed with token=super-secret"),
    );
    const res = await app.inject({
      method: "POST",
      url: "/api/kubectl/logs/",
      payload: { namespace: "default", pod: "my-pod" },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: "kubectl logs failed",
      requestId: expect.any(String),
    });
    expect(JSON.stringify(res.json())).not.toContain("super-secret");
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.stringContaining("super-secret"),
    );
    expect(mockSpan.end).toHaveBeenCalledTimes(1);
  });

  test("records allowlisted span attributes without pod or argument values", async () => {
    await app.inject({
      method: "POST",
      url: "/api/kubectl/logs/",
      payload: {
        namespace: "default",
        pod: "my-pod",
        container: "my-container",
        argument: "--since=1h",
      },
    });
    expect(mockSpan.setAttribute).toHaveBeenCalledWith(
      "kubectl.command",
      "logs",
    );
    expect(mockSpan.setAttribute).toHaveBeenCalledWith(
      "kubectl.object",
      "pod",
    );
    expect(mockSpan.setAttribute).toHaveBeenCalledWith(
      "kubectl.namespace",
      "default",
    );
    expect(mockSpan.setAttribute).not.toHaveBeenCalledWith(
      "parameters",
      expect.anything(),
    );
    const serializedAttributes = JSON.stringify(
      mockSpan.setAttribute.mock.calls,
    );
    expect(serializedAttributes).not.toContain("my-pod");
    expect(serializedAttributes).not.toContain("my-container");
  });

  test("extracts allow-listed container waiting reasons from stderr and message", () => {
    const waitingLine =
      'container "app" in pod "my-pod" is waiting to start: ImagePullBackOff';
    expect(
      ExtractContainerWaitingReason(
        Object.assign(new Error("Command failed"), {
          stderr: Buffer.from(waitingLine),
        }),
      ),
    ).toEqual({ reason: "ImagePullBackOff", container: "app" });
    expect(
      ExtractContainerWaitingReason(new Error(waitingLine)),
    ).toEqual({ reason: "ImagePullBackOff", container: "app" });
    expect(
      ExtractContainerWaitingReason(
        new Error(
          'container "App_Bad" in pod "my-pod" is waiting to start: ContainerCreating',
        ),
      ),
    ).toEqual({ reason: "ContainerCreating" });
    expect(
      ExtractContainerWaitingReason(
        new Error(
          'container "app" in pod "my-pod" is waiting to start: SomeUnknownReason',
        ),
      ),
    ).toBeNull();
    expect(ExtractContainerWaitingReason(new Error("generic failure"))).toBeNull();
  });

  test("returns 409 with the waiting reason instead of a 502", async () => {
    mockExecuteCommand.mockRejectedValue(
      Object.assign(new Error("Command failed"), {
        stderr:
          'Error from server (BadRequest): container "app" in pod "my-pod" is waiting to start: ImagePullBackOff',
      }),
    );
    const res = await app.inject({
      method: "POST",
      url: "/api/kubectl/logs/",
      payload: { namespace: "default", pod: "my-pod" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      error: "Container is waiting: ImagePullBackOff",
      reason: "ImagePullBackOff",
      container: "app",
      requestId: expect.any(String),
    });
    expect(mockSpan.end).toHaveBeenCalledTimes(1);
  });

  test("keeps the generic 502 for a non allow-listed waiting reason", async () => {
    mockExecuteCommand.mockRejectedValue(
      Object.assign(new Error("Command failed"), {
        stderr:
          'container "app" in pod "my-pod" is waiting to start: SomeUnknownReason',
      }),
    );
    const res = await app.inject({
      method: "POST",
      url: "/api/kubectl/logs/",
      payload: { namespace: "default", pod: "my-pod" },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({
      error: "kubectl logs failed",
      requestId: expect.any(String),
    });
  });

  test("returns a clean 404 when the pod no longer exists", async () => {
    mockExecuteCommand.mockRejectedValue(
      Object.assign(new Error("Command failed"), {
        stderr: 'Error from server (NotFound): pods "my-pod" not found',
      }),
    );
    const res = await app.inject({
      method: "POST",
      url: "/api/kubectl/logs/",
      payload: { namespace: "default", pod: "my-pod" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe(
      "This object no longer exists — it may have been deleted since the list was loaded",
    );
    expect(mockSpan.end).toHaveBeenCalledTimes(1);
  });
});

import Fastify from "fastify";
import { RegisterSpaFallback, ShouldServeSpaShell } from "./SpaFallback";

describe("ShouldServeSpaShell", () => {
  test.each([
    "/kubernetes",
    "/kubernetes?search=app.v1",
    "/kubernetes?dialog=details&name=my.pod",
    "/",
  ])("serves the SPA shell for %s", (url) => {
    expect(ShouldServeSpaShell(url)).toBe(true);
  });

  test.each([
    "/api/status?x=1.2",
    "/assets/app.123.js?v=1.2",
    "/favicon.ico",
  ])("does not serve the SPA shell for %s", (url) => {
    expect(ShouldServeSpaShell(url)).toBe(false);
  });

  test("rejects empty and undefined URLs", () => {
    expect(ShouldServeSpaShell(undefined)).toBe(false);
    expect(ShouldServeSpaShell("")).toBe(false);
  });

  test("keeps the /api prefix (with trailing slash) out of the fallback", () => {
    expect(ShouldServeSpaShell("/api/status")).toBe(false);
    // A bare /api has never been treated as an API path
    expect(ShouldServeSpaShell("/api")).toBe(true);
  });
});

describe("RegisterSpaFallback", () => {
  let app: ReturnType<typeof Fastify>;

  beforeAll(async () => {
    app = Fastify();
    // Stand-in for @fastify/static's reply.sendFile (an ESM-only module that
    // Jest cannot load here): the handler only decides whether to call it.
    app.decorateReply(
      "sendFile",
      function (this: {
        header: (name: string, value: string) => unknown;
        send: (payload: string) => unknown;
      }) {
        this.header("content-type", "text/html");
        return this.send("<html>spa shell</html>");
      },
    );
    RegisterSpaFallback(app);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  test.each([
    "/kubernetes",
    "/kubernetes?search=app.v1",
    "/kubernetes?dialog=details&name=my.pod",
  ])("serves the SPA shell for a deep link %s", async (url) => {
    const res = await app.inject({ method: "GET", url });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toContain("spa shell");
  });

  test("keeps a JSON 404 for API and asset paths", async () => {
    const api = await app.inject({ method: "GET", url: "/api/status?x=1.2" });
    expect(api.statusCode).toBe(404);
    expect(api.json()).toEqual({ error: "Not Found" });

    const asset = await app.inject({
      method: "GET",
      url: "/assets/app.123.js?v=1.2",
    });
    expect(asset.statusCode).toBe(404);
    expect(asset.json()).toEqual({ error: "Not Found" });
  });
});

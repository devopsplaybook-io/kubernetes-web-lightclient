import type { FastifyInstance } from "fastify";
import * as path from "path";

/**
 * Whether a request should be answered with the SPA shell (`index.html`) by
 * the 404 handler.
 *
 * The query string is ignored when looking for a file extension: a dotted
 * search or dialog value (an image tag, a version, an `app.kubernetes.io`
 * label) must not turn a client-side route into a 404.
 */
export function ShouldServeSpaShell(rawUrl: string | undefined): boolean {
  if (!rawUrl) {
    return false;
  }
  const pathname = rawUrl.split("?")[0];
  if (!pathname.startsWith("/") || pathname.startsWith("/api/")) {
    return false;
  }
  return !path.extname(pathname);
}

/**
 * Answer unknown non-API, extension-less paths with the SPA shell and
 * everything else with a JSON 404.
 */
export function RegisterSpaFallback(fastify: FastifyInstance): void {
  fastify.setNotFoundHandler((request, reply) => {
    if (ShouldServeSpaShell(request.raw.url)) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (reply as any).sendFile("index.html");
    }
    reply.status(404).send({ error: "Not Found" });
  });
}

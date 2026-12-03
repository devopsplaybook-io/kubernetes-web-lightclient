import { FastifyInstance, RequestGenericInterface } from "fastify";
import { AuthGetLiveUser } from "@devopsplaybook.io/common-utils";
import { RequireAdmin, RequireScope } from "../auth/Authorization";
import { NormalizeError } from "../ErrorHandling";
import { OTelLogger } from "../OTelContext";
import { KubeCache } from "./KubeCache";
import { KubeCtlExecutorGetInstance } from "../kubectl/KubeCtlExecutor";
import { IsRequestQueueFullError } from "../queue/RequestQueue";
import { IsAllowedResourceType } from "../kubectl/KubeCtlValidation";

const logger = OTelLogger().createModuleLogger("KubeResourceRoutes");

export class KubeResourceRoutes {
  private cache: KubeCache;
  // Per-type background refreshes currently in flight, so a hot route or many
  // concurrent clients cannot pile up duplicate kubectl executions.
  private refreshing = new Set<string>();

  constructor(cache: KubeCache) {
    this.cache = cache;
  }

  public async getRoutes(fastify: FastifyInstance): Promise<void> {
    // GET /api/resources/data/:type - Get cached resource data for a type
    // Uses stale-while-revalidate pattern
    interface GetResourceData extends RequestGenericInterface {
      Params: {
        type: string;
      };
      Querystring: {
        force?: string;
      };
    }

    fastify.get<GetResourceData>("/data/:type", async (req, res) => {
      const user = await AuthGetLiveUser(req);
      if (!user) {
        return res.status(401).send({ error: "Unauthorized" });
      }
      if (!(await RequireScope(req, res, "k8s:read"))) {
        return;
      }

      const { type } = req.params;
      const force = req.query.force === "true";
      if (!IsAllowedResourceType(type)) {
        return res.status(400).send({ error: "Invalid resource type" });
      }

      // Forcing a fresh fetch clears the shared cache and runs a synchronous
      // kubectl get, so it is an admin-only action (like POST
      // /api/resources/refresh); a reader could otherwise loop it to saturate
      // the request queue. Normal cached reads stay available to k8s:read.
      if (force && !(await RequireAdmin(req, res))) {
        return;
      }

      logger.debug(
        `Resource data requested: ${type}${force ? " (forced)" : ""}`,
      );

      // If force=true, invalidate the cache before fetching
      if (force) {
        await this.cache.clear(type);
      }

      // Read the cache a single time and compute staleness from the entry
      const cachedEntry = await this.cache.get(type);

      if (cachedEntry) {
        const ageMs = this.cache.getEntryAgeMs(cachedEntry);

        // Past the maximum served age the data is no longer usable: answer
        // `expired` with no payload and refresh in the background so the next
        // request can serve fresh data instead of arbitrarily old rows.
        if (ageMs === null || this.cache.isEntryExpired(cachedEntry)) {
          logger.debug(`Cache expired for ${type}, refreshing in background`);
          this.triggerBackgroundRefresh(type);
          return res.status(200).send({
            cachedAt: cachedEntry.cachedAt,
            ...(ageMs !== null ? { ageMs } : {}),
            status: "expired",
          });
        }

        const stale = this.cache.isStaleEntry(cachedEntry);

        if (stale) {
          // Return stale data immediately, trigger background refresh
          logger.debug(
            `Cache stale for ${type}, returning cached data + background refresh`,
          );
          this.triggerBackgroundRefresh(type);
          return res.status(200).send({
            data: cachedEntry.data,
            cachedAt: cachedEntry.cachedAt,
            ageMs,
            status: "stale",
          });
        }

        // Cache is fresh
        logger.debug(`Cache fresh for ${type}, returning cached data`);
        return res.status(200).send({
          data: cachedEntry.data,
          cachedAt: cachedEntry.cachedAt,
          ageMs,
          status: "fresh",
        });
      }

      // No cache - execute request and wait
      logger.debug(`No cache for ${type}, executing request`);
      try {
        const executor = KubeCtlExecutorGetInstance();
        const result = await executor.executeGetRequest(type);

        // Save to cache
        await this.cache.set(type, result);

        return res.status(200).send({
          data: result,
          cachedAt: new Date().toISOString(),
          ageMs: 0,
          status: "fresh",
        });
      } catch (error) {
        if (IsRequestQueueFullError(error)) {
          return res.status(429).send({
            error: "Server is busy, please retry",
            requestId: req.id,
          });
        }
        const normalized = NormalizeError(error);
        logger.error(
          `[${req.id}] Failed to fetch data for ${type}: ${
            normalized.stack ?? normalized.message
          }`,
        );
        return res.status(503).send({
          error: "Failed to fetch resource data",
          requestId: req.id,
        });
      }
    });
  }

  /**
   * Start a background refresh unless one for this type is already running.
   * Fire-and-forget: the caller answers from the cache immediately.
   */
  private triggerBackgroundRefresh(type: string): void {
    if (this.refreshing.has(type)) {
      return;
    }
    this.refreshing.add(type);
    this.refreshInBackground(type).finally(() => {
      this.refreshing.delete(type);
    });
  }

  private async refreshInBackground(type: string): Promise<void> {
    try {
      const executor = KubeCtlExecutorGetInstance();
      const result = await executor.executeGetRequest(type);
      await this.cache.set(type, result);
      logger.debug(`Background refresh completed for ${type}`);
    } catch (error) {
      const normalized = NormalizeError(error);
      logger.warn(
        `Background refresh failed for ${type}: ${normalized.message}`,
      );
      // Don't throw - this is a background task, failure is non-critical
    }
  }
}

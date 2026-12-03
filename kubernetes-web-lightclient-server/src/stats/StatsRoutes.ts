import { FastifyInstance } from "fastify";
import { AuthGetLiveUser } from "@devopsplaybook.io/common-utils";
import { RequireAdmin, RequireScope } from "../auth/Authorization";
import {
  StatsDataGet,
  StatsDataGetEtag,
  PodResourcesGet,
  PodResourcesGetEtag,
  PodUsageStatsGet,
  PodUsageStatsGetEtag,
} from "./StatsData";
import {
  RecommendationGenerate,
  RecommendationGetCached,
  RecommendationIsEnabled,
  RecommendationIsGenerating,
} from "./StatsDataRecommendation";
import { BuildEtag, SendConditionalJson } from "./StatsEtag";
import { OTelLogger } from "../OTelContext";

const logger = OTelLogger().createModuleLogger("StatsRoutes");

export class StatsRoutes {
  //
  public async getRoutes(fastify: FastifyInstance): Promise<void> {
    //
    fastify.get("/nodes", async (req, res) => {
      const user = await AuthGetLiveUser(req);
      if (!user) {
        return res.status(401).send({ error: "Unauthorized" });
      }
      if (!(await RequireScope(req, res, "stats:read"))) {
        return;
      }
      return SendConditionalJson(req, res, StatsDataGetEtag(), async () => ({
        stats: await StatsDataGet(),
      }));
    });

    fastify.get("/pod-resources", async (req, res) => {
      const user = await AuthGetLiveUser(req);
      if (!user) {
        return res.status(401).send({ error: "Unauthorized" });
      }
      if (!(await RequireScope(req, res, "stats:read"))) {
        return;
      }
      return SendConditionalJson(req, res, PodResourcesGetEtag(), async () => ({
        podResources: await PodResourcesGet(),
      }));
    });

    fastify.get("/pod-usage", async (req, res) => {
      const user = await AuthGetLiveUser(req);
      if (!user) {
        return res.status(401).send({ error: "Unauthorized" });
      }
      if (!(await RequireScope(req, res, "stats:read"))) {
        return;
      }
      return SendConditionalJson(req, res, PodUsageStatsGetEtag(), async () => ({
        podUsageStats: await PodUsageStatsGet(),
      }));
    });

    fastify.get("/recommendation", async (req, res) => {
      const user = await AuthGetLiveUser(req);
      if (!user) {
        return res.status(401).send({ error: "Unauthorized" });
      }
      if (!(await RequireScope(req, res, "stats:read"))) {
        return;
      }
      const recommendation = await RecommendationGetCached();
      const enabled = RecommendationIsEnabled();
      const generating = RecommendationIsGenerating();
      const etag = BuildEtag(
        "recommendation",
        `${enabled ? "on" : "off"}-${
          recommendation?.generatedAt ?? "none"
        }-${generating ? "1" : "0"}`,
      );
      return SendConditionalJson(req, res, etag, () => ({
        enabled,
        generating,
        recommendation,
      }));
    });

    fastify.post("/recommendation/regenerate", async (req, res) => {
      const user = await AuthGetLiveUser(req);
      if (!user) {
        return res.status(401).send({ error: "Unauthorized" });
      }
      if (!(await RequireAdmin(req, res))) {
        return;
      }
      if (!RecommendationIsEnabled()) {
        return res
          .status(400)
          .send({ error: "LLM recommendations are not enabled" });
      }
      if (RecommendationIsGenerating()) {
        return res.status(429).send({
          error: "A recommendation generation is already in progress",
        });
      }
      // The generation can take tens of seconds: run it in the background and
      // let clients poll GET /api/stats/recommendation for the result. Errors
      // are already logged by the generator; this catch only guards against
      // an unhandled rejection.
      RecommendationGenerate().catch((error) => {
        logger.warn(`Recommendation generation failed: ${error.message}`);
      });
      return res.status(202).send({ enabled: true, status: "generating" });
    });
  }
}

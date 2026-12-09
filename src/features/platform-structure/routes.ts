import { Hono } from "hono";

import type { DbOrTx } from "../../db/client";
import {
  getPlatformStructure,
  savePlatformStructure,
} from "../../db/services/platform-structure.service";
import { requireCan, requireUser, type AuthVariables } from "../../lib/auth/middleware";
import { notFound } from "../../lib/error";
import { parseBody, parseId } from "../../lib/parse";
import { ok } from "../../lib/response";
import { platformStructureInputSchema } from "../../types/api";

// 3D platform model for the structure window; one row per project.
// flow: requireUser > requireCan > service > ok
const PREFIX = "/api/v1/projects";

export const platformStructureRoutes = (database?: DbOrTx) => {
  const routes = new Hono<{ Variables: AuthVariables }>();
  routes.use(`${PREFIX}/*`, requireUser(database));

  routes.get(`${PREFIX}/:id/structure`, requireCan("read", "Project"), async (c) => {
    const row = await getPlatformStructure(parseId(c, "id"), database);
    if (!row) throw notFound("Platform structure");
    return ok(c, row.structureData);
  });

  routes.put(`${PREFIX}/:id/structure`, requireCan("modify", "Project"), async (c) => {
    const projectId = parseId(c, "id");
    const data = await parseBody(c, platformStructureInputSchema);
    const row = await savePlatformStructure(projectId, data, database);
    return ok(c, row.structureData);
  });

  return routes;
};

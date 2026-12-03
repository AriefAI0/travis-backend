import { Hono } from "hono";
import { db, type DbOrTx } from "../../db/client";
import {
  getBsiDetailByResultId,
  getCgbDetailByResultId,
  getCiDetailByResultId,
  getCpDetailByResultId,
  getCviDetailByResultId,
  getDviDetailByResultId,
  getFmdDetailByResultId,
  getGviDetailByResultId,
  getPipelineDetailByResultId,
  getResultById,
  getResultEvidence,
  getResultFormState,
  getResultMgiDetailByResultId,
  getRiserDetailByResultId,
  getScourDetailByResultId,
  getSeabedDetailByResultId,
  correctResult,
  listProjectSummary,
} from "../../db/services/result.service";
import { listResultImageSummariesByResultIds } from "../../db/services/result-media.service";
import {
  createAdminImageUploadTicket,
  createAnnotatedUploadTicket,
  createImageUploadTicket,
  finalizeAdminImageUpload,
  getImageDownloadUrl,
  removeResultImage,
} from "../../db/services/result-image.service";
import { listSessionRecordingsByProjectId } from "../../db/services/video.service";
import {
  addUploadedClipToDraft,
  discardUploadedDraft,
  finalizeUploadedClip,
  getUploadedClipPlayUrl,
  getUploadedResultState,
  mintUploadedClipParts,
  removeUploadedClipFromDraft,
  submitUploadedResult,
} from "../../db/services/uploaded-result.service";
import { getTargetResultSidebar, getTargetResultsBatch } from "../../db/services/target-results.service";
import { projectIdOfTarget } from "../../db/services/task-structure.service";
import { findResultImageById } from "../../db/repositories/result-image.repository";
import { findProjectById } from "../../db/repositories/project.repository";
import {
  callerOf,
  isAdministrator,
  requireAbility,
  requireAdministrator,
  requireCan,
  requireUser,
  type AuthVariables,
} from "../../lib/auth/middleware";
import type { Caller } from "../../lib/caller";
import { notFound } from "../../lib/error";
import { parseBody, parseId } from "../../lib/parse";
import { ok } from "../../lib/response";
import {
  createResultImageSchema,
  addUploadedClipSchema,
  finalizeUploadedClipSchema,
  permanentRemoveImageSchema,
  resultCorrectionSchema,
  resultIdsSchema,
  submitUploadedResultSchema,
  targetIdsSchema,
  uploadedClipPartsSchema,
} from "../../types/api";

// read views plus the admin correction and its evidence writes.
// App parity: "no data" is data:null, never 404 — and that includes a row in
// another org, so an id can never be probed for existence.
//
// Scoping is a check-then-read rather than a filtered query. A read has no
// transaction to keep the check and the query together, and a stale check
// costs a null response, never a leak.
// flow: id > owning project > org check > read, else null
// Only these two prefixes are guarded with use(). Every other route here sits
// under a prefix another feature also owns — /api/v1/projects, /api/v1/images,
// /api/v1/descriptions — and a wildcard guard would run requireUser on that
// feature's routes too. Those take the guard inline instead.
const PREFIXES = ["/api/v1/results", "/api/v1/images"];

export const resultRoutes = (database?: DbOrTx) => {
  const routes = new Hono<{ Variables: AuthVariables }>();
  // inline guard for a route under a shared prefix
  const guard = requireUser(database);

  for (const prefix of PREFIXES) {
    routes.use(prefix, requireUser(database));
    routes.use(`${prefix}/*`, requireUser(database));
  }

  // flow: a row's project > org check
  const projectVisible = async (projectId: number | null, caller: Caller) =>
    projectId !== null && (await findProjectById(projectId, caller.organizationId, database)) !== null;

  const resultVisible = async (resultId: number, caller: Caller) => {
    const row = await getResultById(resultId, database);
    return row !== null && (await projectVisible(row.projectId, caller));
  };

  const imageVisible = async (imageId: number, caller: Caller) => {
    const row = await findResultImageById(imageId, database);
    return row !== null && (await resultVisible(row.resultId, caller));
  };

  // The row itself, for a handler that must read its parent after visibility.
  const findVisibleImage = async (imageId: number, caller: Caller) => {
    const row = await findResultImageById(imageId, database);
    if (row === null || !(await resultVisible(row.resultId, caller))) return null;
    return row;
  };

  const targetVisible = async (
    target: { descriptionId?: number | null; partCodeId?: number | null },
    caller: Caller,
  ) => projectVisible(await projectIdOfTarget(target, database ?? db), caller);

  /* ---------- target sidebars ---------- */
  routes.get(
    "/api/v1/descriptions/:id/results",
    guard,
    requireCan("read", "Result"),
    async (c) => {
      const descriptionId = parseId(c, "id");
      const caller = callerOf(c);
      if (!(await targetVisible({ descriptionId }, caller))) return ok(c, []);

      return ok(c, await getTargetResultSidebar({ descriptionId }, database));
    },
  );

  routes.get("/api/v1/part-codes/:id/results", guard, requireCan("read", "Result"), async (c) => {
    const partCodeId = parseId(c, "id");
    const caller = callerOf(c);
    if (!(await targetVisible({ partCodeId }, caller))) return ok(c, []);

    return ok(c, await getTargetResultSidebar({ partCodeId }, database));
  });

  // batch target sidebars: one call for every visible grid row, capped at 100 ids
  routes.post("/api/v1/targets/results", guard, requireCan("read", "Result"), async (c) => {
    const body = await parseBody(c, targetIdsSchema);
    const caller = callerOf(c);

    // The contract is one entry per requested target, never a gap. Every id is
    // passed through, and one the caller may not see comes back blank — the
    // same shape the service gives an id that does not exist at all.
    const batch = await getTargetResultsBatch(body, database);

    for (const descriptionId of body.descriptionIds) {
      if (!(await targetVisible({ descriptionId }, caller))) {
        batch[`description:${descriptionId}`] = {
          target: { descriptionId, partCodeId: null },
          sessions: [],
        };
      }
    }
    for (const partCodeId of body.partCodeIds) {
      if (!(await targetVisible({ partCodeId }, caller))) {
        batch[`partCode:${partCodeId}`] = {
          target: { descriptionId: null, partCodeId },
          sessions: [],
        };
      }
    }

    return ok(c, batch);
  });

  /* ---------- project-scoped reads ---------- */
  // mirrors the app's result:listProjectRecordings channel
  routes.get(
    "/api/v1/projects/:projectId/recordings",
    guard,
    requireCan("read", "Recording"),
    async (c) => {
      const projectId = parseId(c, "projectId");
      if (!(await projectVisible(projectId, callerOf(c)))) return ok(c, []);

      return ok(c, await listSessionRecordingsByProjectId(projectId, database));
    },
  );

  routes.get(
    "/api/v1/projects/:projectId/results/summary",
    guard,
    requireCan("read", "Result"),
    async (c) => {
      const projectId = parseId(c, "projectId");
      if (!(await projectVisible(projectId, callerOf(c)))) return ok(c, null);

      return ok(c, await listProjectSummary(projectId, database));
    },
  );

  /* ---------- per-result reads ---------- */
  // clips + images for one result; always arrays, never 404. A draft reads
  // as empty — only the upload dialog (admin) sees its pending files.
  routes.get("/api/v1/results/:id/evidence", requireCan("read", "Result"), async (c) => {
    const resultId = parseId(c, "id");
    const row = await getResultById(resultId, database);
    if (
      row === null ||
      row.isDraft ||
      !(await projectVisible(row.projectId, callerOf(c)))
    ) {
      return ok(c, { clips: [], images: [] });
    }

    return ok(c, await getResultEvidence(resultId, database));
  });

  // row form state for Continue and the admin editor — null when gone
  routes.get("/api/v1/results/:id/form-state", requireCan("read", "Result"), async (c) => {
    const resultId = parseId(c, "id");
    if (!(await resultVisible(resultId, callerOf(c)))) return ok(c, null);

    return ok(c, await getResultFormState(resultId, database));
  });

  // Admin correction of one completed result. Visibility is checked first so
  // another org's id reads as absent, never as forbidden.
  routes.patch("/api/v1/results/:resultId", async (c) => {
    const resultId = parseId(c, "resultId");
    const caller = callerOf(c);
    const row = await getResultById(resultId, database);
    if (!row || !(await projectVisible(row.projectId, caller))) {
      throw notFound("Result");
    }
    requireAdministrator(c);

    const input = await parseBody(c, resultCorrectionSchema);
    return ok(c, await correctResult(resultId, input, caller, database));
  });

  // typed details: null when the result has no detail of that type
  const detail = (
    path: string,
    read: (resultId: number, database?: DbOrTx) => Promise<unknown>,
  ) =>
    routes.get(path, requireCan("read", "Result"), async (c) => {
      const resultId = parseId(c, "id");
      if (!(await resultVisible(resultId, callerOf(c)))) return ok(c, null);

      return ok(c, await read(resultId, database));
    });

  detail("/api/v1/results/:id/mgi", getResultMgiDetailByResultId);
  detail("/api/v1/results/:id/cp", getCpDetailByResultId);
  detail("/api/v1/results/:id/fmd", getFmdDetailByResultId);
  detail("/api/v1/results/:id/scour", getScourDetailByResultId);
  detail("/api/v1/results/:id/gvi", getGviDetailByResultId);
  detail("/api/v1/results/:id/cvi", getCviDetailByResultId);
  detail("/api/v1/results/:id/dvi", getDviDetailByResultId);
  detail("/api/v1/results/:id/bsi", getBsiDetailByResultId);
  // CAISSON is served under its payload kind "ci", like the stop route
  detail("/api/v1/results/:id/cgb", getCgbDetailByResultId);
  detail("/api/v1/results/:id/riser", getRiserDetailByResultId);
  detail("/api/v1/results/:id/ci", getCiDetailByResultId);
  detail("/api/v1/results/:id/seabed", getSeabedDetailByResultId);
  detail("/api/v1/results/:id/pipeline", getPipelineDetailByResultId);

  // batch read: resultId -> image summaries
  routes.post("/api/v1/images/by-result-ids", requireCan("read", "Result"), async (c) => {
    const body = await parseBody(c, resultIdsSchema);
    const caller = callerOf(c);

    const visible: number[] = [];
    for (const resultId of body.resultIds) {
      if (await resultVisible(resultId, caller)) visible.push(resultId);
    }

    return ok(c, Object.fromEntries(await listResultImageSummariesByResultIds(visible, database)));
  });

  /* ---------- evidence image writes ---------- */
  // evidence image write: mint the row, hand back a presigned PUT.
  // Needs no clip — an image on a result with a failed recording still works.
  routes.post(
    "/api/v1/results/:resultId/images",
    requireCan("create", "Result"),
    async (c) => {
      const resultId = parseId(c, "resultId");
      const caller = callerOf(c);
      if (!(await resultVisible(resultId, caller))) throw notFound("Result");

      const body = await parseBody(c, createResultImageSchema);
      const ticket = await createImageUploadTicket({ resultId, ...body }, caller, database);
      return ok(c, ticket, 201);
    },
  );

  // Admin evidence add: the row stays pending until the object passes checks.
  routes.post("/api/v1/results/:resultId/images/admin", async (c) => {
    const resultId = parseId(c, "resultId");
    const caller = callerOf(c);
    if (!(await resultVisible(resultId, caller))) throw notFound("Result");
    requireAdministrator(c);

    const body = await parseBody(c, createResultImageSchema);
    return ok(c, await createAdminImageUploadTicket({ resultId, ...body }, caller, database), 201);
  });

  // Validate the uploaded object, then make the image visible.
  routes.post("/api/v1/images/:imageId/finalize", async (c) => {
    const imageId = parseId(c, "imageId");
    const caller = callerOf(c);
    if (!(await imageVisible(imageId, caller))) throw notFound("Image");
    requireAdministrator(c);

    return ok(c, await finalizeAdminImageUpload(imageId, caller, database));
  });

  // Finish an uploaded clip: multipart assembly, size, codec, then the still job.
  routes.post("/api/v1/clips/:clipId/finalize", guard, async (c) => {
    const clipId = parseId(c, "clipId");
    requireAdministrator(c);
    const body = await parseBody(c, finalizeUploadedClipSchema);
    return ok(c, await finalizeUploadedClip(clipId, body.parts, callerOf(c), database));
  });

  // Draft state: every file's status plus fresh tickets for pending rows.
  routes.get("/api/v1/results/:resultId/upload-state", guard, async (c) => {
    const resultId = parseId(c, "resultId");
    requireAdministrator(c);
    return ok(c, await getUploadedResultState(resultId, callerOf(c), database));
  });

  // Playback link for a finished upload; pending rows answer 409.
  // ?download=1 names the file the browser saves (original name).
  routes.get("/api/v1/clips/:clipId/play-url", guard, async (c) => {
    const clipId = parseId(c, "clipId");
    requireAdministrator(c);
    return ok(
      c,
      await getUploadedClipPlayUrl(
        clipId,
        callerOf(c),
        database,
        { download: c.req.query("download") === "1" },
      ),
    );
  });

  // Save link for a finished upload: presigned GET that names the original
  // file. Lives outside the draft-only admin surface so viewers can save.
  routes.get("/api/v1/clips/:clipId/download", requireCan("read", "Recording"), async (c) => {
    const clipId = parseId(c, "clipId");
    const clip = await getUploadedClipPlayUrl(clipId, callerOf(c), database, { download: true });

    return ok(c, {
      url: clip.url,
      fileName: clip.originalFileName,
      contentType: clip.contentType,
      fileSizeBytes: clip.fileSizeBytes,
    });
  });

  // One more clip on an open draft: stub row + upload ticket.
  routes.post("/api/v1/results/:resultId/clips", guard, async (c) => {
    const resultId = parseId(c, "resultId");
    requireAdministrator(c);
    const body = await parseBody(c, addUploadedClipSchema);
    return ok(c, await addUploadedClipToDraft(resultId, body, callerOf(c), database), 201);
  });

  // Remove one clip from a draft: aborts its multipart, drops object + row.
  routes.delete("/api/v1/clips/:clipId", guard, async (c) => {
    const clipId = parseId(c, "clipId");
    requireAdministrator(c);
    return ok(c, await removeUploadedClipFromDraft(clipId, callerOf(c), database));
  });

  // Submit: validates the payload, requires every file ready, flips the
  // draft visible. Not idempotent — a second call answers 409.
  routes.post("/api/v1/results/:resultId/submit", guard, async (c) => {
    const resultId = parseId(c, "resultId");
    requireAdministrator(c);
    const body = await parseBody(c, submitUploadedResultSchema);
    return ok(c, await submitUploadedResult(resultId, body, callerOf(c), database));
  });

  // Discard a draft: aborts multiparts, deletes objects, deletes rows.
  routes.delete("/api/v1/results/:resultId", guard, async (c) => {
    const resultId = parseId(c, "resultId");
    requireAdministrator(c);
    return ok(c, await discardUploadedDraft(resultId, callerOf(c), database));
  });

  // Multi-hour uploads re-mint part URLs instead of stretching one TTL.
  routes.post("/api/v1/clips/:clipId/multipart/parts", guard, async (c) => {
    const clipId = parseId(c, "clipId");
    requireAdministrator(c);
    const body = await parseBody(c, uploadedClipPartsSchema);
    return ok(c, await mintUploadedClipParts(clipId, body.partNumbers, callerOf(c), database));
  });

  // Fresh URL for copy, save, or download; the variant is resolved per request.
  routes.get("/api/v1/images/:imageId/download-url", requireCan("read", "Result"), async (c) => {
    const imageId = parseId(c, "imageId");
    if (!(await imageVisible(imageId, callerOf(c)))) throw notFound("Image");

    return ok(c, await getImageDownloadUrl(imageId, database));
  });

  // annotated twin of an EXISTING image — same imageId, second upload
  routes.post("/api/v1/images/:imageId/annotated", requireCan("modify", "Result"), async (c) => {
    const imageId = parseId(c, "imageId");
    const caller = callerOf(c);
    if (!(await imageVisible(imageId, caller))) throw notFound("Image");

    return ok(c, await createAnnotatedUploadTicket(imageId, caller, database), 201);
  });

  // Permanent removal of one image and its raw/annotated objects.
  // flow: visible > lifecycle branch > confirmation > objects > row
  // A live inspection is the operator's own capture. An RA mark is theirs while
  // unarchived. Anything finished, archived, or legacy stays admin-only, and an
  // administrator keeps every branch.
  routes.delete("/api/v1/images/:imageId", async (c) => {
    const imageId = parseId(c, "imageId");
    const caller = callerOf(c);
    const image = await findVisibleImage(imageId, caller);
    if (image === null) throw notFound("Image");

    const parent = await getResultById(image.resultId, database);
    const operatorAction =
      parent !== null && parent.archivedAt === null
        ? parent.isRa
          ? ("modify" as const)
          : parent.layer !== null && parent.masterEndMs === null
            ? ("create" as const)
            : null
        : null;

    if (!isAdministrator(c.get("ability"))) {
      if (operatorAction === null) requireAdministrator(c);
      else requireAbility(c, operatorAction, "Result");
    }

    await parseBody(c, permanentRemoveImageSchema);

    return ok(c, await removeResultImage(imageId, caller, database));
  });

  return routes;
};

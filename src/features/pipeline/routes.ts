import { Hono } from "hono";
import { db, type DbOrTx } from "../../db/client";
import {
  addPipelineClip,
  finalizePipelineClip,
  getPipelineClipUrl,
  listPipelineClips,
  mintPipelineClipParts,
  removePipelineClip,
} from "../../db/services/pipeline-clip.service";
import { importPipelineSheets } from "../../db/services/pipeline-import.service";
import {
  addPipelineEvent,
  createBlankPipelineSession,
  editPipelineEvent,
  getPipelineSession,
  listPipelineSessionsForTarget,
  removePipelineEvent,
  removePipelineSession,
  renamePipelineSession,
} from "../../db/services/pipeline.service";
import { callerOf, requireUser, type AuthVariables } from "../../lib/auth/middleware";
import { AppError } from "../../lib/error";
import { parseBody, parseId, parseQuery } from "../../lib/parse";
import { ok } from "../../lib/response";
import {
  pipelineClipCreateSchema,
  pipelineClipPartsSchema,
  pipelineEventInputSchema,
  pipelineEventPatchSchema,
  pipelineFinalizeClipSchema,
  pipelineTargetSchema,
  pipelineSessionPatchSchema,
} from "../../types/api";
import { parsePipelineWorkbook } from "./parse-sheet";

const PREFIX = "/api/v1/pipeline";

// An Excel event log is a few hundred rows; anything far larger is a mistake.
const MAX_WORKBOOK_BYTES = 32 * 1024 * 1024;

// pull the uploaded workbook off the form
const readWorkbook = async (form: FormData) => {
  const file = form.get("file");
  if (!(file instanceof File)) {
    throw new AppError(400, "validation_error", "file: expected an .xlsx upload");
  }
  if (file.size === 0) throw new AppError(400, "validation_error", "file: upload is empty");
  if (file.size > MAX_WORKBOOK_BYTES) {
    throw new AppError(413, "payload_too_large", `file: ${file.size} bytes exceeds ${MAX_WORKBOOK_BYTES}`);
  }
  return { fileName: file.name, buffer: Buffer.from(await file.arrayBuffer()) };
};

// multipart fields arrive as strings: blank means "not sent"
const idField = (form: FormData, name: string): number | undefined => {
  const raw = form.get(name);
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : undefined;
};

const sheetField = (form: FormData): string | undefined => {
  const raw = form.get("sheet");
  return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : undefined;
};

// pipeline transport: workbook import, the event log, and clip uploads.
// Sessions hang off the one PIPELINE result the first import creates, so the
// import names a part code instead of a result id.
export const pipelineRoutes = (database?: DbOrTx) => {
  const routes = new Hono<{ Variables: AuthVariables }>();

  routes.use(PREFIX, requireUser(database));
  routes.use(`${PREFIX}/*`, requireUser(database));

  // ---- sessions ----

  // flow: target ids > existing pipeline result > sessions
  routes.get(`${PREFIX}/sessions`, async (c) => {
    const query = parseQuery(c, pipelineTargetSchema);
    return ok(c, await listPipelineSessionsForTarget(query, callerOf(c), database));
  });

  // flow: session id > org guard > detail
  routes.get(`${PREFIX}/sessions/:sessionId`, async (c) => {
    const sessionId = parseId(c, "sessionId");
    const eventType = c.req.query("eventType") ?? undefined;
    return ok(c, await getPipelineSession(sessionId, callerOf(c), { eventType }, database));
  });

  // Check name and organization before renaming.
  routes.patch(`${PREFIX}/sessions/:sessionId`, async (c) => {
    const sessionId = parseId(c, "sessionId");
    const body = await parseBody(c, pipelineSessionPatchSchema);
    return ok(c, await renamePipelineSession(sessionId, body.sheetName, callerOf(c), database));
  });

  routes.delete(`${PREFIX}/sessions/:sessionId`, async (c) => {
    const sessionId = parseId(c, "sessionId");
    return ok(c, await removePipelineSession(sessionId, callerOf(c), database));
  });

  // a blank table behind the app's "+ Table" tab, filled later
  // flow: target > pipeline result > empty "Table N" session
  routes.post(`${PREFIX}/sessions`, async (c) => {
    const body = await parseBody(c, pipelineTargetSchema);
    return ok(c, await createBlankPipelineSession(body, callerOf(c), database), 201);
  });

  // ---- import ----

  // parse only, no writes: the app previews sheets before importing them
  routes.post(`${PREFIX}/import/preview`, async (c) => {
    const form = await c.req.formData();
    const workbook = await readWorkbook(form);
    const sheets = await parsePipelineWorkbook(workbook.buffer, { sheet: sheetField(form) });

    return ok(c, {
      fileName: workbook.fileName,
      sheets: sheets.map(({ events, ...sheet }) => ({
        ...sheet,
        eventCount: events.length,
        sample: events.slice(0, 5).map((event) => ({
          eventType: event.eventType,
          kp: event.kp,
          taskCode: event.taskCode,
        })),
      })),
    });
  });

  // flow: workbook > parse sheets > pipeline result > one tx per sheet
  routes.post(`${PREFIX}/import`, async (c) => {
    const form = await c.req.formData();
    const workbook = await readWorkbook(form);
    const sheets = await parsePipelineWorkbook(workbook.buffer, { sheet: sheetField(form) });

    const target = {
      descriptionId: idField(form, "descriptionId"),
      partCodeId: idField(form, "partCodeId"),
    };
    const replace = form.get("replace") === "true";
    const sessionId = idField(form, "sessionId");

    return ok(
      c,
      await importPipelineSheets(
        { fileName: workbook.fileName, replace, sessionId },
        sheets,
        target,
        callerOf(c),
        database,
      ),
    );
  });

  // ---- events ----

  routes.post(`${PREFIX}/sessions/:sessionId/events`, async (c) => {
    const sessionId = parseId(c, "sessionId");
    const body = await parseBody(c, pipelineEventInputSchema);
    return ok(c, await addPipelineEvent(sessionId, body, callerOf(c), database), 201);
  });

  routes.patch(`${PREFIX}/events/:eventId`, async (c) => {
    const eventId = parseId(c, "eventId");
    const body = await parseBody(c, pipelineEventPatchSchema);
    return ok(c, await editPipelineEvent(eventId, body, callerOf(c), database));
  });

  routes.delete(`${PREFIX}/events/:eventId`, async (c) => {
    const eventId = parseId(c, "eventId");
    return ok(c, await removePipelineEvent(eventId, callerOf(c), database));
  });

  // ---- clips ----

  routes.get(`${PREFIX}/sessions/:sessionId/clips`, async (c) => {
    const sessionId = parseId(c, "sessionId");
    return ok(c, await listPipelineClips(sessionId, callerOf(c), database));
  });

  // register + ticket in one call; the app then PUTs straight to MinIO
  routes.post(`${PREFIX}/sessions/:sessionId/clips`, async (c) => {
    const sessionId = parseId(c, "sessionId");
    const body = await parseBody(c, pipelineClipCreateSchema);
    return ok(
      c,
      await addPipelineClip(
        {
          sessionId,
          fileName: body.fileName,
          contentType: body.contentType,
          fileSizeBytes: body.fileSizeBytes,
          kpStart: body.kpStart?.toFixed(3) ?? null,
          kpEnd: body.kpEnd?.toFixed(3) ?? null,
        },
        callerOf(c),
        database,
      ),
      201,
    );
  });

  routes.post(`${PREFIX}/clips/:clipId/parts`, async (c) => {
    const clipId = parseId(c, "clipId");
    const body = await parseBody(c, pipelineClipPartsSchema);
    return ok(c, await mintPipelineClipParts(clipId, body.partNumbers, callerOf(c), database));
  });

  routes.post(`${PREFIX}/clips/:clipId/finalize`, async (c) => {
    const clipId = parseId(c, "clipId");
    const body = await parseBody(c, pipelineFinalizeClipSchema);
    return ok(c, await finalizePipelineClip(clipId, body.parts, callerOf(c), database));
  });

  routes.get(`${PREFIX}/clips/:clipId/url`, async (c) => {
    const clipId = parseId(c, "clipId");
    const download = c.req.query("download") === "true";
    return ok(c, await getPipelineClipUrl(clipId, callerOf(c), { download }, database));
  });

  routes.delete(`${PREFIX}/clips/:clipId`, async (c) => {
    const clipId = parseId(c, "clipId");
    return ok(c, await removePipelineClip(clipId, callerOf(c), database));
  });

  return routes;
};

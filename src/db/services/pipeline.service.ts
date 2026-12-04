import type { Caller } from "../../lib/caller";
import { AppError, notFound } from "../../lib/error";
import { log } from "../../lib/logger";
import { minio } from "../../lib/minio_storage/clients";
import { env } from "../../config/env";
import { mintGetUrl } from "../../lib/minio_storage/mint";
import {
  pipelineClipObjectKey,
  pipelineClipPosterKey,
} from "../../lib/minio_storage/paths";
import { db, type DbOrTx } from "../client";
import { findProjectById } from "../repositories/project.repository";
import { createResultRecord, findResultById } from "../repositories/result.repository";
import {
  countPipelineEventsBySessionIds,
  createPipelineEventRecords,
  createPipelineSession,
  deletePipelineEventById,
  deletePipelineSessionById,
  findPipelineEventById,
  findPipelineResultIdByTarget,
  findPipelineSessionById,
  findPipelineSessionBySheet,
  listPipelineClipRecordsBySessionId,
  listPipelineClipRecordsBySessionIds,
  listPipelineEventRecordsBySessionId,
  listPipelineSessionRecordsByResultId,
  maxPipelineEventRowIndex,
  updatePipelineEventById,
  updatePipelineSessionById,
  type PipelineClipRow,
  type PipelineEventRow,
  type PipelineSessionRow,
} from "../repositories/pipeline.repository";
import { getCurrentInspectionForm } from "./inspection-form.service";
import { resolveInspectionTarget } from "./inspection.service";

// ---- views ----

export type PipelineClipView = {
  clipId: number;
  sessionId: number;
  sequence: number;
  originalFileName: string | null;
  kpStart: string | null;
  kpEnd: string | null;
  durationMs: number | null;
  contentType: string | null;
  fileSizeBytes: number | null;
  browserPlayable: boolean | null;
  uploadStatus: PipelineClipRow["uploadStatus"];
  thumbnailUrl: string | null;
};

export type PipelineEventView = {
  eventId: number;
  sessionId: number;
  rowIndex: number;
  eventType: string;
  eventAt: string | null;
  startTime: string | null;
  videoTimestampSec: number | null;
  remarks: string;
  kp: string | null;
  easting: string | null;
  northing: string | null;
  comment: string;
  taskCode: string | null;
  cpMv: number | null;
  pairId: number | null;
};

export type PipelineSessionView = {
  sessionId: number;
  resultId: number;
  sheetName: string;
  direction: string | null;
  kpDirection: string;
  kpStart: string | null;
  kpEnd: string | null;
  sessionDate: string | null;
  sourceFileName: string | null;
  eventCount: number;
  inspectedCount: number;
  clipCount: number;
  clips: PipelineClipView[];
};

export type PipelineSessionDetailView = PipelineSessionView & {
  events: PipelineEventView[];
};

// numeric columns stay strings; timestamps become ISO for the client
// flow: row > view > mint poster link for a finished clip
const toClipView = async (clip: PipelineClipRow): Promise<PipelineClipView> => ({
  clipId: clip.clipId,
  sessionId: clip.sessionId,
  sequence: clip.sequence,
  originalFileName: clip.originalFileName,
  kpStart: clip.kpStart,
  kpEnd: clip.kpEnd,
  durationMs: clip.durationMs,
  contentType: clip.contentType,
  fileSizeBytes: clip.fileSizeBytes,
  browserPlayable: clip.browserPlayable,
  uploadStatus: clip.uploadStatus,
  thumbnailUrl: await thumbnailUrlOf(clip),
});

// poster lives next to the clip; long ttl because the app caches the image
const THUMBNAIL_TTL_SECONDS = 24 * 60 * 60;

const thumbnailUrlOf = async (clip: PipelineClipRow): Promise<string | null> => {
  if (clip.uploadStatus !== "ready" || !clip.storageStem) return null;
  return mintGetUrl(
    env.BUCKET_MEDIA,
    pipelineClipPosterKey(clip.storageStem, clip.clipId),
    THUMBNAIL_TTL_SECONDS,
  );
};

export const toEventView = (event: PipelineEventRow): PipelineEventView => ({
  eventId: event.eventId,
  sessionId: event.sessionId,
  rowIndex: event.rowIndex,
  eventType: event.eventType,
  eventAt: event.eventAt?.toISOString() ?? null,
  startTime: event.startTime,
  videoTimestampSec: event.videoTimestampSec,
  remarks: event.remarks,
  kp: event.kp,
  easting: event.easting,
  northing: event.northing,
  comment: event.comment,
  taskCode: event.taskCode,
  cpMv: event.cpMv,
  pairId: event.pairId,
});

const toSessionView = (
  session: PipelineSessionRow,
  counts: { eventCount: number; inspectedCount: number },
  clips: PipelineClipView[],
): PipelineSessionView => ({
  sessionId: session.sessionId,
  resultId: session.resultId,
  sheetName: session.sheetName,
  direction: session.direction,
  kpDirection: session.kpDirection,
  kpStart: session.kpStart,
  kpEnd: session.kpEnd,
  sessionDate: session.sessionDate?.toISOString() ?? null,
  sourceFileName: session.sourceFileName,
  eventCount: counts.eventCount,
  inspectedCount: counts.inspectedCount,
  clipCount: clips.length,
  clips,
});

// ---- guards ----

// load a session and prove its result sits in the caller's org
// flow: session > result > project(org) > session
export const loadPipelineSessionForCaller = async (
  sessionId: number,
  caller: Caller,
  database: DbOrTx = db,
) => {
  const session = await findPipelineSessionById(sessionId, database);
  if (!session) throw notFound("pipeline session");

  const resultRow = await findResultById(session.resultId, database);
  if (!resultRow) throw notFound("pipeline session");

  const project = await findProjectById(resultRow.projectId, caller.organizationId, database);
  if (!project) throw notFound("pipeline session");

  return { session, result: resultRow, project };
};

// ---- writes used by the Excel import ----

export type PipelineSessionInsert = {
  resultId: number;
  sheetName: string;
  direction: string | null;
  kpDirection: string;
  kpStart: string | null;
  kpEnd: string | null;
  sessionDate: Date | null;
  sourceFileName: string | null;
};

// one sheet lands as one session; the caller supplies the tx
export const addPipelineSession = async (
  input: PipelineSessionInsert,
  tx: DbOrTx,
) => {
  const session = await createPipelineSession(input, tx);
  if (!session) throw new Error("pipeline session insert returned no row");
  return session;
};

// bulk event rows in one round trip, pairs linked in a second pass
export const addPipelineEvents = async (
  sessionId: number,
  events: {
    eventType: string;
    eventAt: Date | null;
    startTime?: string | null;
    videoTimestampSec?: number | null;
    remarks?: string;
    kp: string | null;
    easting: string | null;
    northing: string | null;
    comment: string;
    taskCode: string | null;
    cpMv: number | null;
    // index into this batch of the paired start row
    pairWith?: number;
  }[],
  tx: DbOrTx,
) => {
  const inserted = await createPipelineEventRecords(
    events.map((event, index) => ({
      sessionId,
      rowIndex: index,
      eventType: event.eventType,
      eventAt: event.eventAt,
      startTime: event.startTime ?? event.eventAt?.toISOString().slice(11, 19) ?? null,
      videoTimestampSec: event.videoTimestampSec ?? null,
      remarks: event.remarks ?? "",
      kp: event.kp,
      easting: event.easting,
      northing: event.northing,
      comment: event.comment,
      taskCode: event.taskCode,
      cpMv: event.cpMv,
    })),
    tx,
  );

  // flow: insert all rows > map batch index to id > link both directions
  for (const [index, event] of events.entries()) {
    if (event.pairWith === undefined) continue;
    const row = inserted[index];
    const peer = inserted[event.pairWith];
    if (!row || !peer) continue;
    await updatePipelineEventById(row.eventId, { pairId: peer.eventId }, tx);
    row.pairId = peer.eventId;
  }

  return inserted;
};

// a blank table the app adds before any Excel exists
// flow: target > result > first free "Table N" > empty session
const BLANK_SHEET_PREFIX = "Table";

export const createBlankPipelineSession = async (
  target: PipelineTargetInput,
  caller: Caller,
  database: DbOrTx = db,
): Promise<PipelineSessionView> => {
  const resultRow = await getOrCreatePipelineResult(target, caller, database);
  if (!resultRow) throw new Error("pipeline result insert returned no row");

  const existing = await listPipelineSessionRecordsByResultId(resultRow.resultId, database);
  const taken = new Set(existing.map((session) => session.sheetName));

  // numbering never reuses a name, so a deleted table leaves a gap
  let index = existing.length + 1;
  while (taken.has(`${BLANK_SHEET_PREFIX} ${index}`)) index += 1;

  const session = await addPipelineSession(
    {
      resultId: resultRow.resultId,
      sheetName: `${BLANK_SHEET_PREFIX} ${index}`,
      direction: null,
      kpDirection: "asc",
      kpStart: null,
      kpEnd: null,
      sessionDate: null,
      sourceFileName: null,
    },
    database,
  );

  return toSessionView(session, { eventCount: 0, inspectedCount: 0 }, []);
};

// ---- reads ----

export const listPipelineSessions = async (
  resultId: number,
  caller: Caller,
  database: DbOrTx = db,
): Promise<PipelineSessionView[]> => {
  const resultRow = await findResultById(resultId, database);
  if (!resultRow) return [];

  const project = await findProjectById(resultRow.projectId, caller.organizationId, database);
  if (!project) throw notFound("result");

  const sessions = await listPipelineSessionRecordsByResultId(resultId, database);
  if (sessions.length === 0) return [];

  const sessionIds = sessions.map((session) => session.sessionId);
  const [counts, clips] = await Promise.all([
    countPipelineEventsBySessionIds(sessionIds, database),
    listPipelineClipRecordsBySessionIds(sessionIds, database),
  ]);

  const countBySession = new Map(counts.map((row) => [row.sessionId, row]));
  const clipsBySession = new Map<number, PipelineClipRow[]>();
  for (const clip of clips) {
    const list = clipsBySession.get(clip.sessionId) ?? [];
    list.push(clip);
    clipsBySession.set(clip.sessionId, list);
  }

  return Promise.all(
    sessions.map(async (session) =>
      toSessionView(
        session,
        countBySession.get(session.sessionId) ?? {
          sessionId: session.sessionId,
          eventCount: 0,
          inspectedCount: 0,
        },
        await Promise.all((clipsBySession.get(session.sessionId) ?? []).map(toClipView)),
      ),
    ),
  );
};

export const getPipelineSession = async (
  sessionId: number,
  caller: Caller,
  filters: { eventType?: string } = {},
  database: DbOrTx = db,
): Promise<PipelineSessionDetailView> => {
  const { session } = await loadPipelineSessionForCaller(sessionId, caller, database);

  const [events, counts, clips] = await Promise.all([
    listPipelineEventRecordsBySessionId(sessionId, filters.eventType, database),
    countPipelineEventsBySessionIds([sessionId], database),
    listPipelineClipRecordsBySessionIds([sessionId], database),
  ]);

  return {
    ...toSessionView(
      session,
      counts[0] ?? { sessionId, eventCount: 0, inspectedCount: 0 },
      await Promise.all(clips.map(toClipView)),
    ),
    events: events.map(toEventView),
  };
};

// Rename within the caller's organization.
// flow: scope > name conflict > save
export const renamePipelineSession = async (
  sessionId: number,
  sheetName: string,
  caller: Caller,
  database: DbOrTx = db,
): Promise<{ sessionId: number; sheetName: string }> => {
  const { session } = await loadPipelineSessionForCaller(sessionId, caller, database);
  const existing = await findPipelineSessionBySheet(session.resultId, sheetName, database);
  if (existing && existing.sessionId !== sessionId) {
    throw new AppError(409, "session_exists", `Table "${sheetName}" already exists. Choose another name.`);
  }
  const updated = await updatePipelineSessionById(sessionId, { sheetName }, database);
  if (!updated) throw notFound("pipeline session");
  return { sessionId: updated.sessionId, sheetName: updated.sheetName };
};

// ---- event writes ----

// delete the session, then drop its clips from MinIO best-effort
export const removePipelineSession = async (
  sessionId: number,
  caller: Caller,
  database: DbOrTx = db,
) => {
  const { session } = await loadPipelineSessionForCaller(sessionId, caller, database);
  const clips = await listPipelineClipRecordsBySessionId(sessionId, database);

  const deleted = await deletePipelineSessionById(sessionId, database);
  if (!deleted) throw notFound("pipeline session");

  // flow: row gone first, objects after; a failed delete leaves orphans only
  for (const clip of clips) {
    if (!clip.storageStem || !clip.contentType) continue;
    const key = pipelineClipObjectKey(clip.storageStem, clip.clipId, clip.contentType);
    if (!key) continue;
    try {
      await minio.removeObject(env.BUCKET_MEDIA, key);
    } catch (error) {
      log.warn("pipeline clip cleanup failed", { clipId: clip.clipId, error: String(error) });
    }
  }

  return { sessionId: deleted.sessionId };
};

export type PipelineEventInput = {
  eventType?: string;
  eventAt?: Date | null;
  startTime?: string | null;
  videoTimestampSec?: number | null;
  remarks?: string;
  kp?: number | null;
  easting?: number | null;
  northing?: number | null;
  comment?: string;
  taskCode?: string | null;
  cpMv?: number | null;
  pairId?: number | null;
};

// a numeric column takes a string; null clears it
const numericText = (value: number | null | undefined) =>
  value === undefined ? undefined : value === null ? null : value.toFixed(3);

export const addPipelineEvent = async (
  sessionId: number,
  input: PipelineEventInput,
  caller: Caller,
  database: DbOrTx = db,
): Promise<PipelineEventView> => {
  await loadPipelineSessionForCaller(sessionId, caller, database);

  if (!input.eventType) {
    throw new AppError(400, "validation_error", "eventType is required");
  }

  const rowIndex = (await maxPipelineEventRowIndex(sessionId, database)) + 1;
  const created = await createPipelineEventRecords(
    [
      {
        sessionId,
        rowIndex,
        eventType: input.eventType,
        eventAt: input.eventAt ?? null,
        startTime: input.startTime !== undefined ? input.startTime : input.eventAt?.toISOString().slice(11, 19) ?? null,
        videoTimestampSec: input.videoTimestampSec ?? null,
        remarks: input.remarks ?? "",
        kp: numericText(input.kp) ?? null,
        easting: numericText(input.easting) ?? null,
        northing: numericText(input.northing) ?? null,
        comment: input.comment ?? "",
        taskCode: input.taskCode ?? null,
        cpMv: input.cpMv ?? null,
        pairId: input.pairId ?? null,
      },
    ],
    database,
  );

  const row = created[0];
  if (!row) throw new Error("pipeline event insert returned no row");
  return toEventView(row);
};

// patch one row; a pair id must point at a row of the same session
export const editPipelineEvent = async (
  eventId: number,
  input: PipelineEventInput,
  caller: Caller,
  database: DbOrTx = db,
): Promise<PipelineEventView> => {
  const event = await findPipelineEventById(eventId, database);
  if (!event) throw notFound("pipeline event");

  await loadPipelineSessionForCaller(event.sessionId, caller, database);

  if (input.pairId !== undefined && input.pairId !== null) {
    const target = await findPipelineEventById(input.pairId, database);
    if (!target || target.sessionId !== event.sessionId) {
      throw new AppError(400, "validation_error", "pairId must be an event of the same session");
    }
    if (target.eventId === event.eventId) {
      throw new AppError(400, "validation_error", "an event cannot pair with itself");
    }
  }

  const updated = await updatePipelineEventById(
    eventId,
    {
      eventType: input.eventType,
      eventAt: input.eventAt,
      startTime: input.startTime !== undefined ? input.startTime : input.eventAt === null ? null : input.eventAt?.toISOString().slice(11, 19),
      videoTimestampSec: input.videoTimestampSec,
      remarks: input.remarks,
      kp: numericText(input.kp),
      easting: numericText(input.easting),
      northing: numericText(input.northing),
      comment: input.comment,
      taskCode: input.taskCode,
      cpMv: input.cpMv,
      pairId: input.pairId,
    },
    database,
  );

  if (!updated) throw notFound("pipeline event");
  return toEventView(updated);
};

export const removePipelineEvent = async (
  eventId: number,
  caller: Caller,
  database: DbOrTx = db,
) => {
  const event = await findPipelineEventById(eventId, database);
  if (!event) throw notFound("pipeline event");

  await loadPipelineSessionForCaller(event.sessionId, caller, database);

  // the pair FK is ON DELETE SET NULL, so the surviving row unpairs itself
  const deleted = await deletePipelineEventById(eventId, database);
  if (!deleted) throw notFound("pipeline event");

  return { eventId: deleted.eventId };
};

// ---- pipeline result bootstrap ----

export type PipelineTargetInput = {
  descriptionId?: number;
  partCodeId?: number;
};

// Import has no result id yet: find or create the one PIPELINE result
// flow: resolve target > org guard > reuse existing > create submitted result
export const getOrCreatePipelineResult = async (
  target: PipelineTargetInput,
  caller: Caller,
  database: DbOrTx = db,
) => {
  const resolved = await resolveInspectionTarget(target, database);

  const project = await findProjectById(resolved.projectId, caller.organizationId, database);
  if (!project) throw notFound("project");

  const existing = await findPipelineResultIdByTarget(
    { descriptionId: resolved.descriptionId, partCodeId: resolved.partCodeId },
    database,
  );
  if (existing) return findResultById(existing.resultId, database);

  const form = await getCurrentInspectionForm(project.projectId, "PIPELINE", database);
  const now = new Date();

  const created = await createResultRecord(
    {
      projectId: project.projectId,
      sessionId: null,
      descriptionId: resolved.descriptionId,
      partCodeId: resolved.partCodeId,
      inspectionTypeCode: "PIPELINE",
      resultClass: "normal",
      isDraft: false,
      layer: null,
      displayNumber: null,
      masterStartMs: now.getTime(),
      masterEndMs: now.getTime(),
      inspectionFormId: form.inspectionFormId,
      remarks: null,
      customValues: null,
      submittedPayload: null,
    },
    database,
  );

  if (!created) throw new Error("result insert returned no row");
  return created;
};

// sessions behind an existing pipeline result; never creates the result
// flow: target > matching result > sessions
export const listPipelineSessionsForTarget = async (
  target: PipelineTargetInput,
  caller: Caller,
  database: DbOrTx = db,
): Promise<{ resultId: number | null; sessions: PipelineSessionView[] }> => {
  const resolved = await resolveInspectionTarget(target, database);
  const project = await findProjectById(resolved.projectId, caller.organizationId, database);
  if (!project) throw notFound("project");

  const found = await findPipelineResultIdByTarget(
    { descriptionId: resolved.descriptionId, partCodeId: resolved.partCodeId },
    database,
  );
  if (!found) return { resultId: null, sessions: [] };

  return { resultId: found.resultId, sessions: await listPipelineSessions(found.resultId, caller, database) };
};

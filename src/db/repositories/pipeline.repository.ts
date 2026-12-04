import { and, asc, eq, inArray, sql } from "drizzle-orm";

import { db, type DbOrTx } from "../client";
import { pipelineClip, pipelineEvent, pipelineSession, result } from "../schema";

export type PipelineSessionRow = typeof pipelineSession.$inferSelect;
export type PipelineClipRow = typeof pipelineClip.$inferSelect;
export type PipelineEventRow = typeof pipelineEvent.$inferSelect;

export type PipelineSessionCounts = {
  sessionId: number;
  eventCount: number;
  // a row counts as inspected once it carries a task code or a CP reading
  inspectedCount: number;
};

// ---- sessions ----

export const createPipelineSession = async (
  data: typeof pipelineSession.$inferInsert,
  database: DbOrTx = db,
) => {
  const created = await database.insert(pipelineSession).values(data).returning();
  return created[0] ?? null;
};

export const findPipelineSessionById = async (
  sessionId: number,
  database: DbOrTx = db,
) =>
  (await database.query.pipelineSession.findFirst({
    where: eq(pipelineSession.sessionId, sessionId),
  })) ?? null;

// Block concurrent event inserts during replacement.
export const lockPipelineSessionById = async (sessionId: number, database: DbOrTx) =>
  database.select().from(pipelineSession)
    .where(eq(pipelineSession.sessionId, sessionId)).for("update");

// re-import guard: one sheet per result
export const findPipelineSessionBySheet = async (
  resultId: number,
  sheetName: string,
  database: DbOrTx = db,
) =>
  (await database.query.pipelineSession.findFirst({
    where: and(
      eq(pipelineSession.resultId, resultId),
      eq(pipelineSession.sheetName, sheetName),
    ),
  })) ?? null;

export const listPipelineSessionRecordsByResultId = async (
  resultId: number,
  database: DbOrTx = db,
) =>
  database.query.pipelineSession.findMany({
    where: eq(pipelineSession.resultId, resultId),
    orderBy: asc(pipelineSession.sheetName),
  });

export const updatePipelineSessionById = async (
  sessionId: number,
  data: Partial<typeof pipelineSession.$inferInsert>,
  database: DbOrTx = db,
) => {
  const updated = await database
    .update(pipelineSession)
    .set(data)
    .where(eq(pipelineSession.sessionId, sessionId))
    .returning();
  return updated[0] ?? null;
};

export const deletePipelineSessionById = async (
  sessionId: number,
  database: DbOrTx = db,
) => {
  const deleted = await database
    .delete(pipelineSession)
    .where(eq(pipelineSession.sessionId, sessionId))
    .returning();
  return deleted[0] ?? null;
};

// ---- clips ----

export const createPipelineClip = async (
  data: typeof pipelineClip.$inferInsert,
  database: DbOrTx = db,
) => {
  const created = await database.insert(pipelineClip).values(data).returning();
  return created[0] ?? null;
};

export const findPipelineClipById = async (
  clipId: number,
  database: DbOrTx = db,
) =>
  (await database.query.pipelineClip.findFirst({
    where: eq(pipelineClip.clipId, clipId),
  })) ?? null;

export const listPipelineClipRecordsBySessionId = async (
  sessionId: number,
  database: DbOrTx = db,
) =>
  database.query.pipelineClip.findMany({
    where: eq(pipelineClip.sessionId, sessionId),
    orderBy: asc(pipelineClip.sequence),
  });

// batched clip read for the session list (kills the per-session N+1)
export const listPipelineClipRecordsBySessionIds = async (
  sessionIds: number[],
  database: DbOrTx = db,
) => {
  if (sessionIds.length === 0) return [];

  return database.query.pipelineClip.findMany({
    where: inArray(pipelineClip.sessionId, sessionIds),
    orderBy: [asc(pipelineClip.sessionId), asc(pipelineClip.sequence)],
  });
};

export const maxPipelineClipSequence = async (
  sessionId: number,
  database: DbOrTx = db,
) =>
  (
    await database
      .select({ sequence: sql<number>`coalesce(max(${pipelineClip.sequence}), 0)::int` })
      .from(pipelineClip)
      .where(eq(pipelineClip.sessionId, sessionId))
  )[0]?.sequence ?? 0;

export const updatePipelineClipById = async (
  clipId: number,
  data: Partial<typeof pipelineClip.$inferInsert>,
  database: DbOrTx = db,
) => {
  const updated = await database
    .update(pipelineClip)
    .set(data)
    .where(eq(pipelineClip.clipId, clipId))
    .returning();
  return updated[0] ?? null;
};

export const deletePipelineClipById = async (
  clipId: number,
  database: DbOrTx = db,
) => {
  const deleted = await database
    .delete(pipelineClip)
    .where(eq(pipelineClip.clipId, clipId))
    .returning();
  return deleted[0] ?? null;
};

// ---- results ----

// oldest submitted PIPELINE result for one target: a re-import reuses it
// flow: target > project guard > matching result > lowest id
export const findPipelineResultIdByTarget = async (
  target: { descriptionId: number | null; partCodeId: number | null },
  database: DbOrTx = db,
) =>
  (
    await database
      .select({ resultId: result.resultId })
      .from(result)
      .where(
        and(
          eq(result.inspectionTypeCode, "PIPELINE"),
          eq(result.isDraft, false),
          target.descriptionId !== null
            ? eq(result.descriptionId, target.descriptionId)
            : eq(result.partCodeId, target.partCodeId ?? 0),
        ),
      )
      .orderBy(asc(result.resultId))
      .limit(1)
  )[0] ?? null;

// ---- events ----

// bulk insert, order preserved: the returned rows line up with `values`
export const createPipelineEventRecords = async (
  values: (typeof pipelineEvent.$inferInsert)[],
  database: DbOrTx = db,
) => {
  if (values.length === 0) return [];

  return database.insert(pipelineEvent).values(values).returning();
};

// second pass of a pair write: the start row's id only exists after insert
export const linkPipelineEventPair = async (
  eventId: number,
  pairId: number,
  database: DbOrTx = db,
) => {
  const updated = await database
    .update(pipelineEvent)
    .set({ pairId })
    .where(eq(pipelineEvent.eventId, eventId))
    .returning();
  return updated[0] ?? null;
};

export const findPipelineEventById = async (
  eventId: number,
  database: DbOrTx = db,
) =>
  (await database.query.pipelineEvent.findFirst({
    where: eq(pipelineEvent.eventId, eventId),
  })) ?? null;

// row order is the log order: KP is not monotonic, so never sort by KP
export const listPipelineEventRecordsBySessionId = async (
  sessionId: number,
  eventType?: string,
  database: DbOrTx = db,
) =>
  database.query.pipelineEvent.findMany({
    where: eventType
      ? and(
          eq(pipelineEvent.sessionId, sessionId),
          eq(pipelineEvent.eventType, eventType),
        )
      : eq(pipelineEvent.sessionId, sessionId),
    orderBy: asc(pipelineEvent.rowIndex),
  });

export const maxPipelineEventRowIndex = async (
  sessionId: number,
  database: DbOrTx = db,
) =>
  (
    await database
      .select({ rowIndex: sql<number>`coalesce(max(${pipelineEvent.rowIndex}), -1)::int` })
      .from(pipelineEvent)
      .where(eq(pipelineEvent.sessionId, sessionId))
  )[0]?.rowIndex ?? -1;

export const updatePipelineEventById = async (
  eventId: number,
  data: Partial<typeof pipelineEvent.$inferInsert>,
  database: DbOrTx = db,
) => {
  const updated = await database
    .update(pipelineEvent)
    .set(data)
    .where(eq(pipelineEvent.eventId, eventId))
    .returning();
  return updated[0] ?? null;
};

// drop every event of a session but keep the session row and its clips
export const deletePipelineEventsBySessionId = async (
  sessionId: number,
  database: DbOrTx = db,
) =>
  database
    .delete(pipelineEvent)
    .where(eq(pipelineEvent.sessionId, sessionId))
    .returning({ eventId: pipelineEvent.eventId });

export const deletePipelineEventById = async (
  eventId: number,
  database: DbOrTx = db,
) => {
  const deleted = await database
    .delete(pipelineEvent)
    .where(eq(pipelineEvent.eventId, eventId))
    .returning();
  return deleted[0] ?? null;
};

// one grouped read for every session's counters
export const countPipelineEventsBySessionIds = async (
  sessionIds: number[],
  database: DbOrTx = db,
): Promise<PipelineSessionCounts[]> => {
  if (sessionIds.length === 0) return [];

  return database
    .select({
      sessionId: pipelineEvent.sessionId,
      eventCount: sql<number>`count(*)::int`,
      inspectedCount: sql<number>`count(*) filter (
        where ${pipelineEvent.taskCode} is not null or ${pipelineEvent.cpMv} is not null
      )::int`,
    })
    .from(pipelineEvent)
    .where(inArray(pipelineEvent.sessionId, sessionIds))
    .groupBy(pipelineEvent.sessionId);
};

import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";

import { db, type DbOrTx } from "../client";
import { recordingIngest, recordingIngestSegment, session, videoClip } from "../schema";

export type VideoClipPlaybackRow = {
  clipId: number;
  resultId: number;
  // uploaded clips carry no session; the live read paths filter them out
  sessionId: number | null;
  sessionStartEpoch: number | null;
  sessionEndEpoch: number | null;
  startOffsetMs: number;
  endOffsetMs: number | null;
  // Object key of the clip's card still; null until the still job has run.
  thumbnailKey: string | null;
  // uploaded clips only: playback type and lifecycle flag
  contentType: string | null;
  uploadStatus: "pending" | "ready" | "failed";
  // uploaded clips only: object stem, the whole source for native playback
  storageStem: string | null;
  sourceKind: "live" | "uploaded";
  // uploads only, from ffprobe at finalize; false means "download to play"
  browserPlayable: boolean | null;
};

export const createVideoClipRecord = async (
  data: typeof videoClip.$inferInsert,
  database: DbOrTx = db,
) => {
  const createdVideoClips = await database
    .insert(videoClip)
    .values(data)
    .returning();

  return createdVideoClips[0] ?? null;
};

export const listVideoClipRecords = async (database: DbOrTx = db) =>
  database.query.videoClip.findMany({
    orderBy: asc(videoClip.clipId),
  });

export const findVideoClipById = async (
  clipId: number,
  database: DbOrTx = db,
) =>
  (await database.query.videoClip.findFirst({
    where: eq(videoClip.clipId, clipId),
  })) ?? null;

export const listVideoClipRecordsByResultId = async (
  resultId: number,
  database: DbOrTx = db,
) =>
  database.query.videoClip.findMany({
    where: eq(videoClip.resultId, resultId),
    // oldest take first, so `.at(-1)` is the newest admission
    orderBy: [asc(videoClip.startOffsetMs), asc(videoClip.clipId)],
  });

/** Batched clip read across many results (bulk delete key collection). */
export const listVideoClipRecordsByResultIds = async (
  resultIds: number[],
  database: DbOrTx = db,
) => {
  if (resultIds.length === 0) return [];

  return database.query.videoClip.findMany({
    where: inArray(videoClip.resultId, resultIds),
    orderBy: asc(videoClip.clipId),
  });
};

export const findActiveVideoClipByResultId = async (
  resultId: number,
  database: DbOrTx = db,
) =>
  (await database.query.videoClip.findFirst({
    where: and(
      eq(videoClip.resultId, resultId),
      isNull(videoClip.endOffsetMs),
    ),
    orderBy: asc(videoClip.startOffsetMs),
  })) ?? null;

// open clips across all results (endOffsetMs null = open, regardless of status)
export const listActiveVideoClipRecords = async (database: DbOrTx = db) =>
  database.query.videoClip.findMany({
    where: isNull(videoClip.endOffsetMs),
    orderBy: asc(videoClip.startOffsetMs),
  });

export const listVideoClipRecordsBySessionId = async (
  sessionId: number,
  database: DbOrTx = db,
) =>
  database.query.videoClip.findMany({
    where: eq(videoClip.sessionId, sessionId),
    orderBy: asc(videoClip.startOffsetMs),
  });

export const findVideoClipPlaybackRowById = async (
  clipId: number,
  database: DbOrTx = db,
): Promise<VideoClipPlaybackRow | null> =>
  (await database
    .select({
      clipId: videoClip.clipId,
      resultId: videoClip.resultId,
      sessionId: videoClip.sessionId,
      sessionStartEpoch: session.startEpoch,
      sessionEndEpoch: session.endEpoch,
      startOffsetMs: videoClip.startOffsetMs,
      endOffsetMs: videoClip.endOffsetMs,
      thumbnailKey: videoClip.thumbnailKey,
      contentType: videoClip.contentType,
      uploadStatus: videoClip.uploadStatus,
      storageStem: videoClip.storageStem,
      sourceKind: videoClip.sourceKind,
      browserPlayable: videoClip.browserPlayable,
    })
    .from(videoClip)
    .leftJoin(
      session,
      eq(session.sessionId, videoClip.sessionId),
    )
    .where(eq(videoClip.clipId, clipId))
    .limit(1))[0] ?? null;

/** Batched playback rows across many results (kills the sidebar N+1). */
export const listVideoClipPlaybackRowsByResultIds = async (
  resultIds: number[],
  database: DbOrTx = db,
): Promise<VideoClipPlaybackRow[]> => {
  if (resultIds.length === 0) {
    return [];
  }

  return database
    .select({
      clipId: videoClip.clipId,
      resultId: videoClip.resultId,
      sessionId: videoClip.sessionId,
      sessionStartEpoch: session.startEpoch,
      sessionEndEpoch: session.endEpoch,
      startOffsetMs: videoClip.startOffsetMs,
      endOffsetMs: videoClip.endOffsetMs,
      thumbnailKey: videoClip.thumbnailKey,
      contentType: videoClip.contentType,
      uploadStatus: videoClip.uploadStatus,
      storageStem: videoClip.storageStem,
      sourceKind: videoClip.sourceKind,
      browserPlayable: videoClip.browserPlayable,
    })
    .from(videoClip)
    .leftJoin(
      session,
      eq(session.sessionId, videoClip.sessionId),
    )
    .where(inArray(videoClip.resultId, resultIds))
    .orderBy(
      asc(videoClip.resultId),
      asc(videoClip.startOffsetMs),
      asc(videoClip.clipId),
    );
};

export const updateVideoClipById = async (
  clipId: number,
  data: Partial<typeof videoClip.$inferInsert>,
  database: DbOrTx = db,
) => {
  const updatedVideoClips = await database
    .update(videoClip)
    .set(data)
    .where(eq(videoClip.clipId, clipId))
    .returning();

  return updatedVideoClips[0] ?? null;
};

// Clips that hold at least one sealed segment but no card still yet. The job
// decides nothing here: it takes the first segment and stores one still.
export const listClipIdsWithThumbnailWork = async (
  database: DbOrTx = db,
): Promise<number[]> =>
  (
    await database
      .selectDistinct({ clipId: recordingIngest.clipId })
      .from(recordingIngest)
      .innerJoin(videoClip, eq(videoClip.clipId, recordingIngest.clipId))
      .innerJoin(
        recordingIngestSegment,
        eq(recordingIngestSegment.ingestId, recordingIngest.ingestId),
      )
      .where(and(isNotNull(recordingIngest.clipId), isNull(videoClip.thumbnailKey)))
  ).map((row) => row.clipId!);

// Pending uploads for the resume card: ids, status, and the multipart handle.
export const listPendingUploadedClipsByResultId = async (
  resultId: number,
  database: DbOrTx = db,
) =>
  database.query.videoClip.findMany({
    where: and(
      eq(videoClip.resultId, resultId),
      eq(videoClip.sourceKind, "uploaded"),
      eq(videoClip.uploadStatus, "pending"),
    ),
    orderBy: asc(videoClip.clipId),
  });

// Uploaded clips have no segments: the ready ones without a still come alone.
export const listUploadedClipIdsWithThumbnailWork = async (
  database: DbOrTx = db,
): Promise<number[]> =>
  (
    await database
      .select({ clipId: videoClip.clipId })
      .from(videoClip)
      .where(
        and(
          eq(videoClip.sourceKind, "uploaded"),
          eq(videoClip.uploadStatus, "ready"),
          isNull(videoClip.thumbnailKey),
        ),
      )
  ).map((row) => row.clipId);

export const deleteVideoClipById = async (
  clipId: number,
  database: DbOrTx = db,
) => {
  const deletedVideoClips = await database
    .delete(videoClip)
    .where(eq(videoClip.clipId, clipId))
    .returning();

  return deletedVideoClips[0] ?? null;
};

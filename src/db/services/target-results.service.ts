// Sidebar: results grouped by session for a description or part-code target.
// Same batched evidence reads as the item sidebar.
import type { DbOrTx } from "../client";
import {
  listResultRecordsByDescriptionId,
  listResultRecordsByPartCodeId,
  listResultRecordsByTargetIds,
} from "../repositories/result.repository";
import { listSessionsByIds } from "./session.service";
import { listVideoClipPlaybackByResultIds } from "./video.service";
import { listResultImageSummariesByResultIds, mintTimelineThumbnailUrl } from "./result-media.service";
import { listPendingImageResultIds } from "../repositories/result-image.repository";
import { clipPlaybackUrl, listPlayableClipIds } from "./recording-playback.service";

export type TargetResultsQuery = {
  descriptionId?: number;
  partCodeId?: number;
};

export type TargetResultsBatchQuery = {
  descriptionIds: number[];
  partCodeIds: number[];
};

type ResultRow = Awaited<ReturnType<typeof listResultRecordsByDescriptionId>>[number];

// an RA mark has no session, so the session sidebar has no bucket for it
const withSession = (rows: ResultRow[]) =>
  rows.filter((row): row is ResultRow & { sessionId: number } => row.sessionId !== null);

const toIsoString = (value: Date) => value.toISOString();

// one evidence pass for a whole result set; the maps keep the loop query-free
const loadEvidenceLookups = async (results: ResultRow[], database?: DbOrTx) => {
  const sessionIds = [...new Set(withSession(results).map((row) => row.sessionId))];
  const resultIds = results.map((row) => row.resultId);

  const [sessionRecords, imagesByResultId, clipsByResultId, pendingImageResultIds] =
    await Promise.all([
      listSessionsByIds(sessionIds, database),
      listResultImageSummariesByResultIds(resultIds, database),
      listVideoClipPlaybackByResultIds(resultIds, database),
      listPendingImageResultIds(resultIds, database),
    ]);

  const playableClipIds = await listPlayableClipIds(
    [...clipsByResultId.values()].flat().map((clip) => clip.clipId),
    database,
  );

  return {
    sessionById: new Map(sessionRecords.map((session) => [session.sessionId, session])),
    imagesByResultId,
    clipsByResultId,
    playableClipIds,
    pendingImageResultIdSet: new Set(pendingImageResultIds),
  };
};

type EvidenceLookups = Awaited<ReturnType<typeof loadEvidenceLookups>>;

// flow: rows + lookups > group by session (null bucket = admin upload) > sidebar
const buildSessions = async (results: ResultRow[], lookups: EvidenceLookups) => {
  const { sessionById, imagesByResultId, clipsByResultId, playableClipIds } = lookups;
  const { pendingImageResultIdSet } = lookups;

  const resultsBySessionId = new Map<number | null, ResultRow[]>();
  for (const row of results) {
    const bucket = resultsBySessionId.get(row.sessionId) ?? [];
    bucket.push(row);
    resultsBySessionId.set(row.sessionId, bucket);
  }

  // live sessions in id order, the uploaded bucket last
  const sessionKeys = [...resultsBySessionId.keys()].sort((a, b) =>
    a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b,
  );

  return Promise.all(
    sessionKeys.map(async (sessionId) => {
      const sessionRecord = sessionId === null ? undefined : sessionById.get(sessionId);
      const rows = resultsBySessionId.get(sessionId) ?? [];

      return {
        sessionId,
        sessionName: sessionRecord?.name ?? null,
        sessionDisplayNumber: sessionRecord?.displayNumber ?? null,
        // the drawer labels sessionless rows as uploads, not recordings
        source: sessionId === null ? ("uploaded" as const) : ("live" as const),
        results: await Promise.all(
            rows.map(async (row) => {
              const entryImages = imagesByResultId.get(row.resultId) ?? [];
              const entryClips = clipsByResultId.get(row.resultId) ?? [];
              const uploadStatus = entryClips.some((clip) => clip.uploadStatus === "pending")
                ? ("pending" as const)
                : pendingImageResultIdSet.has(row.resultId)
                  ? ("pending" as const)
                  : entryClips.some((clip) => clip.uploadStatus === "failed")
                    ? ("failed" as const)
                    : ("ready" as const);
              return {
                resultId: row.resultId,
                inspectionTypeCode: row.inspectionTypeCode,
                inspectionTypeName: row.inspectionTypeCode,
                layer: row.layer,
                displayNumber: row.displayNumber,
                masterStartMs: row.masterStartMs,
                masterEndMs: row.masterEndMs,
                remarks: row.remarks,
                createdAt: toIsoString(row.createdAt),
                updatedAt: toIsoString(row.updatedAt),
                uploadStatus,
                images: entryImages,
                posterUrl: entryImages[0]?.url ?? null,
                clips: await Promise.all(
                  entryClips.map(async (clipPlayback) => ({
                    clipId: clipPlayback.clipId,
                    resultId: clipPlayback.resultId,
                    startOffsetMs: clipPlayback.startOffsetMs,
                    endOffsetMs: clipPlayback.endOffsetMs,
                    durationMs: clipPlayback.durationMs,
                    startEpochMs: clipPlayback.startEpochMs,
                    endEpochMs: clipPlayback.endEpochMs,
                    eventMarkers: clipPlayback.eventMarkers,
                    contentType: clipPlayback.contentType,
                    uploadStatus: clipPlayback.uploadStatus,
                    sourceKind: clipPlayback.sourceKind,
                    browserPlayable: clipPlayback.browserPlayable,
                    videoUrl: await clipPlaybackUrl(clipPlayback, playableClipIds),
                    thumbnailUrl: await mintTimelineThumbnailUrl(clipPlayback.thumbnailKey),
                  })),
                ),
              };
            }),
          ),
      };
    }),
  );
};

// flow: results by target > lookups > group by session
export const getTargetResultSidebar = async (
  query: TargetResultsQuery,
  database?: DbOrTx,
) => {
  const results = query.descriptionId
    ? await listResultRecordsByDescriptionId(query.descriptionId, database)
    : query.partCodeId
      ? await listResultRecordsByPartCodeId(query.partCodeId, database)
      : [];

  return {
    target: {
      descriptionId: query.descriptionId ?? null,
      partCodeId: query.partCodeId ?? null,
    },
    sessions: await buildSessions(results, await loadEvidenceLookups(results, database)),
  };
};

// flow: results by target ids > one lookup pass > one sidebar per target
// keys match the app's node keys: "description:<id>" / "partCode:<id>"
export const getTargetResultsBatch = async (
  query: TargetResultsBatchQuery,
  database?: DbOrTx,
) => {
  const results = await listResultRecordsByTargetIds(
    query.descriptionIds,
    query.partCodeIds,
    database,
  );

  // every requested target gets an entry, empty when it has no results
  const targets = [
    ...query.descriptionIds.map((descriptionId) => ({
      key: `description:${descriptionId}`,
      target: { descriptionId, partCodeId: null },
      rows: [] as ResultRow[],
    })),
    ...query.partCodeIds.map((partCodeId) => ({
      key: `partCode:${partCodeId}`,
      target: { descriptionId: null, partCodeId },
      rows: [] as ResultRow[],
    })),
  ];
  const targetByKey = new Map(targets.map((entry) => [entry.key, entry]));

  for (const row of results) {
    const key =
      row.descriptionId !== null ? `description:${row.descriptionId}` : `partCode:${row.partCodeId}`;
    targetByKey.get(key)?.rows.push(row);
  }

  const lookups = await loadEvidenceLookups(results, database);

  return Object.fromEntries(
    await Promise.all(
      targets.map(async ({ key, target, rows }) => [
        key,
        { target, sessions: await buildSessions(rows, lookups) },
      ]),
    ),
  );
};

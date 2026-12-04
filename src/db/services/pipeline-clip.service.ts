import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Caller } from "../../lib/caller";
import { env } from "../../config/env";
import { AppError, notFound } from "../../lib/error";
import { probeUploadedVideo, runFfmpegBounded } from "../../lib/ffmpeg";
import { log } from "../../lib/logger";
import { minio } from "../../lib/minio_storage/clients";
import {
  PRESIGN_PUT_TTL_SECONDS,
  mintDownloadUrl,
  mintGetUrl,
  mintPutUrl,
} from "../../lib/minio_storage/mint";
import {
  completeMultipart,
  initiateMultipart,
  listMultipartParts,
  mintPartUrl,
  partSizeFor,
  type UploadedPart,
} from "../../lib/minio_storage/multipart";
import { pipelineClipLeaf, pipelineClipPosterKey, pipelineClipStem } from "../../lib/minio_storage/paths";
import { db, type DbOrTx } from "../client";
import { findProjectById } from "../repositories/project.repository";
import { findResultById } from "../repositories/result.repository";
import {
  createPipelineClip,
  deletePipelineClipById,
  findPipelineClipById,
  findPipelineSessionById,
  listPipelineClipRecordsBySessionId,
  maxPipelineClipSequence,
  updatePipelineClipById,
} from "../repositories/pipeline.repository";
import { loadPipelineSessionForCaller } from "./pipeline.service";

export type PipelineClipTicket =
  | { clipId: number; fileName: string; mode: "single"; url: string; expiresAt: string }
  | { clipId: number; fileName: string; mode: "multipart"; uploadId: string; partSize: number };

export type PipelineClipView = {
  clipId: number;
  fileName: string | null;
  contentType: string | null;
  fileSizeBytes: number | null;
  durationMs: number | null;
  sequence: number;
  kpStart: string | null;
  kpEnd: string | null;
  uploadStatus: string;
  browserPlayable: boolean;
  thumbnailUrl: string | null;
};

// clip > session > result > org-scoped project > storage leaf
// flow: read rows > guard org > build stem
const loadPipelineClip = async (clipId: number, caller: Caller, database?: DbOrTx) => {
  const clip = await findPipelineClipById(clipId, database);
  if (!clip) throw notFound("Pipeline clip");

  const session = await findPipelineSessionById(clip.sessionId, database);
  if (!session) throw notFound("Pipeline clip");

  const resultRow = await findResultById(session.resultId, database);
  if (!resultRow) throw notFound("Pipeline clip");

  const project = await findProjectById(resultRow.projectId, caller.organizationId, database);
  if (!project) throw notFound("Pipeline clip");

  const stem = pipelineClipStem({
    projectNumber: project.displayNumber,
    projectTitle: project.title,
    uploadedAt: session.createdAt,
    resultId: resultRow.resultId,
    sheetName: session.sheetName,
  });

  return { clip, session, project, stem };
};

const SINGLE_PUT_MAX_BYTES = 64 * 1024 * 1024;

// storage identity of one clip; null when the contentType is unknown
const leafFor = (
  clip: { clipId: number; contentType: string | null },
  loaded: Awaited<ReturnType<typeof loadPipelineClip>>,
) =>
  pipelineClipLeaf({
    projectNumber: loaded.project.displayNumber,
    projectTitle: loaded.project.title,
    uploadedAt: loaded.session.createdAt,
    resultId: loaded.session.resultId,
    sheetName: loaded.session.sheetName,
    clipId: clip.clipId,
    contentType: clip.contentType ?? "",
  });

// one clip's upload ticket: single PUT below the cut, multipart above it
const mintPipelineClipTicket = async (
  clip: { clipId: number; contentType: string | null; fileSizeBytes: number | null; originalFileName: string | null },
  loaded: Awaited<ReturnType<typeof loadPipelineClip>>,
): Promise<PipelineClipTicket> => {
  const leaf = leafFor(clip, loaded);
  if (!leaf) throw new AppError(400, "validation_error", `unsupported contentType ${clip.contentType}`);
  const fileName = clip.originalFileName ?? leaf.key.slice(leaf.key.lastIndexOf("/") + 1);

  if (clip.fileSizeBytes !== null && clip.fileSizeBytes <= SINGLE_PUT_MAX_BYTES) {
    return {
      clipId: clip.clipId,
      fileName,
      mode: "single",
      url: await mintPutUrl(leaf.bucket, leaf.key),
      expiresAt: new Date(Date.now() + PRESIGN_PUT_TTL_SECONDS * 1000).toISOString(),
    };
  }

  const uploadId = await initiateMultipart(leaf.bucket, leaf.key, clip.contentType ?? "");
  await updatePipelineClipById(clip.clipId, { multipartUploadId: uploadId });

  return {
    clipId: clip.clipId,
    fileName,
    mode: "multipart",
    uploadId,
    partSize: partSizeFor(clip.fileSizeBytes ?? 0),
  };
};

// register a clip row and hand back its upload ticket
export const addPipelineClip = async (
  input: {
    sessionId: number;
    fileName: string;
    contentType: string;
    fileSizeBytes: number;
    kpStart?: string | null;
    kpEnd?: string | null;
  },
  caller: Caller,
  database?: DbOrTx,
): Promise<PipelineClipTicket> => {
  await loadPipelineSessionForCaller(input.sessionId, caller, database);

  const sequence = (await maxPipelineClipSequence(input.sessionId, database)) + 1;
  const clip = await createPipelineClip(
    {
      sessionId: input.sessionId,
      sequence,
      originalFileName: input.fileName,
      contentType: input.contentType,
      fileSizeBytes: input.fileSizeBytes,
      kpStart: input.kpStart ?? null,
      kpEnd: input.kpEnd ?? null,
      uploadStatus: "pending",
    },
    database,
  );
  if (!clip) throw new Error("pipeline clip insert returned no row");

  const loaded = await loadPipelineClip(clip.clipId, caller, database);
  // keep the stem on the row so session delete can drop the object
  await updatePipelineClipById(clip.clipId, { storageStem: loaded.stem }, database);
  return mintPipelineClipTicket(clip, loaded);
};

// presigned part urls for the rest of a multipart upload
export const mintPipelineClipParts = async (
  clipId: number,
  partNumbers: number[],
  caller: Caller,
  database?: DbOrTx,
): Promise<{ parts: { partNumber: number; url: string }[] }> => {
  const loaded = await loadPipelineClip(clipId, caller, database);
  if (!loaded.clip.multipartUploadId) {
    throw new AppError(409, "wrong_state", "clip is not an in-progress multipart upload");
  }
  if (loaded.clip.uploadStatus !== "pending") {
    throw new AppError(409, "wrong_state", "clip upload already finished");
  }

  const leaf = leafFor(loaded.clip, loaded);
  if (!leaf) throw new AppError(400, "validation_error", "clip has no storage key");

  const parts = [];
  for (const partNumber of partNumbers) {
    parts.push({
      partNumber,
      url: await mintPartUrl(leaf.bucket, leaf.key, loaded.clip.multipartUploadId, partNumber),
    });
  }
  return { parts };
};

// finish a clip upload: merge parts > probe > mark ready
export const finalizePipelineClip = async (
  clipId: number,
  parts: UploadedPart[],
  caller: Caller,
  database?: DbOrTx,
) => {
  const loaded = await loadPipelineClip(clipId, caller, database);
  const { clip } = loaded;
  const leaf = leafFor(clip, loaded);
  if (!leaf) throw new AppError(400, "validation_error", "clip has no storage key");

  if (clip.uploadStatus === "ready") {
    return {
      clipId,
      uploadStatus: "ready" as const,
      durationMs: clip.durationMs ?? 0,
      browserPlayable: clip.browserPlayable === true,
      contentType: clip.contentType,
    };
  }
  if (clip.uploadStatus === "failed") {
    throw new AppError(409, "clip_corrupt", "clip upload already failed");
  }

  // flow: list stored parts > merge with the client's etags > complete
  if (clip.multipartUploadId) {
    const stored = await listMultipartParts(leaf.bucket, leaf.key, clip.multipartUploadId).catch(() => []);
    const merged = new Map(stored.map((part) => [part.part, part.etag]));
    for (const part of parts) merged.set(part.partNumber, part.etag);

    await completeMultipart(
      leaf.bucket,
      leaf.key,
      clip.multipartUploadId,
      Array.from(merged, ([partNumber, etag]) => ({ partNumber, etag: etag ?? "" })),
    );
  }

  const stat = await minio.statObject(leaf.bucket, leaf.key).catch(() => null);
  if (!stat) throw new AppError(409, "clip_not_uploaded", "clip object is missing from storage");
  if (clip.fileSizeBytes !== null && Number(stat.size) !== clip.fileSizeBytes) {
    throw new AppError(409, "size_mismatch", `expected ${clip.fileSizeBytes} bytes, stored ${stat.size}`);
  }

  // a broken container must not stay pending forever
  let probe;
  try {
    probe = await probeUploadedVideo(await mintGetUrl(leaf.bucket, leaf.key));
  } catch (error) {
    await updatePipelineClipById(clipId, { uploadStatus: "failed" }, database);
    log.error("pipeline clip probe failed", {
      clipId,
      error: error instanceof Error ? error.message : String(error),
    });
    throw new AppError(409, "clip_corrupt", "clip cannot be probed");
  }

  const durationMs = Math.max(1, Math.round(probe.durationSec * 1000));
  const browserPlayable = browserPlayableOf(probe.videoCodec, probe.container);
  await updatePipelineClipById(
    clipId,
    {
      durationMs,
      fileSizeBytes: Number(stat.size),
      uploadStatus: "ready",
      multipartUploadId: null,
      browserPlayable,
    },
    database,
  );

  // poster is best effort: a failure costs a thumbnail, never the upload
  let thumbnailUrl: string | null = null;
  try {
    await storeClipPoster(loaded.stem, clipId, durationMs, await mintGetUrl(leaf.bucket, leaf.key));
    thumbnailUrl = await mintGetUrl(
      leaf.bucket,
      pipelineClipPosterKey(loaded.stem, clipId),
      THUMBNAIL_TTL_SECONDS,
    );
  } catch (error) {
    log.warn("pipeline clip poster failed", {
      clipId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return {
    clipId,
    uploadStatus: "ready" as const,
    durationMs,
    browserPlayable,
    contentType: clip.contentType,
    thumbnailUrl,
  };
};

// playable or downloadable url for a ready clip
export const getPipelineClipUrl = async (
  clipId: number,
  caller: Caller,
  options: { download?: boolean } = {},
  database?: DbOrTx,
) => {
  const loaded = await loadPipelineClip(clipId, caller, database);
  if (loaded.clip.uploadStatus !== "ready") {
    throw new AppError(409, "clip_not_ready", "clip is still uploading");
  }

  const leaf = leafFor(loaded.clip, loaded);
  if (!leaf) throw new AppError(400, "validation_error", "clip has no storage key");

  const ttlSeconds = 24 * 60 * 60;
  const fileName = loaded.clip.originalFileName ?? `pipeline-clip-${clipId}`;
  const url = options.download
    ? await mintDownloadUrl(leaf.bucket, leaf.key, fileName, ttlSeconds)
    : await mintGetUrl(leaf.bucket, leaf.key, ttlSeconds);

  return {
    url,
    expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    durationMs: loaded.clip.durationMs ?? 0,
    contentType: loaded.clip.contentType,
    fileSizeBytes: loaded.clip.fileSizeBytes,
    playback: "native" as const,
    browserPlayable: loaded.clip.browserPlayable === true,
    originalFileName: fileName,
  };
};

// list a session's clips, oldest first
export const listPipelineClips = async (sessionId: number, caller: Caller, database?: DbOrTx) => {
  await loadPipelineSessionForCaller(sessionId, caller, database);
  const clips = await listPipelineClipRecordsBySessionId(sessionId, database);
  return Promise.all(
    clips.map(
      async (clip): Promise<PipelineClipView> => ({
        clipId: clip.clipId,
        fileName: clip.originalFileName,
        contentType: clip.contentType,
        fileSizeBytes: clip.fileSizeBytes,
        durationMs: clip.durationMs,
        sequence: clip.sequence,
        kpStart: clip.kpStart,
        kpEnd: clip.kpEnd,
        uploadStatus: clip.uploadStatus,
        browserPlayable: clip.browserPlayable === true,
        thumbnailUrl: await clipThumbnailUrl(clip.storageStem, clip.clipId, clip.uploadStatus),
      }),
    ),
  );
};

// poster links are cached by the app, so they outlive a session read
const THUMBNAIL_TTL_SECONDS = 24 * 60 * 60;
const POSTER_WIDTH = 1280;

// only a finished clip has a poster next to its video
const clipThumbnailUrl = (
  stem: string | null,
  clipId: number,
  uploadStatus: string,
): Promise<string> | null =>
  stem && uploadStatus === "ready"
    ? mintGetUrl(env.BUCKET_MEDIA, pipelineClipPosterKey(stem, clipId), THUMBNAIL_TTL_SECONDS)
    : null;

// grab one frame next to the clip object; caller catches, the clip stays ready
// flow: presigned url > temp dir > ffmpeg still > put poster.jpg
const storeClipPoster = async (
  stem: string,
  clipId: number,
  durationMs: number,
  url: string,
): Promise<void> => {
  const directory = await mkdtemp(path.join(tmpdir(), `pipeline-poster-${clipId}-`));
  try {
    const file = path.join(directory, "poster.jpg");
    // a clip shorter than a second would seek past its own end
    const atSeconds = durationMs >= 2000 ? 1 : 0;

    await runFfmpegBounded(
      env.FFMPEG_PATH,
      [
        "-y",
        "-ss",
        String(atSeconds),
        "-i",
        url,
        "-frames:v",
        "1",
        "-update",
        "1",
        "-vf",
        `scale=${POSTER_WIDTH}:-2`,
        file,
      ],
      env.FFMPEG_TIMEOUT_MS,
    );

    const body = await readFile(file);
    if (body.byteLength === 0) throw new Error("ffmpeg wrote an empty poster");

    await minio.putObject(env.BUCKET_MEDIA, pipelineClipPosterKey(stem, clipId), body, body.byteLength, {
      "Content-Type": "image/jpeg",
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

// drop one clip row and its stored object
export const removePipelineClip = async (clipId: number, caller: Caller, database?: DbOrTx) => {
  const loaded = await loadPipelineClip(clipId, caller, database);
  const leaf = leafFor(loaded.clip, loaded);

  await deletePipelineClipById(clipId, database);

  // storage cleanup is best-effort, the row is already gone
  if (!leaf) return;
  await minio.removeObject(leaf.bucket, leaf.key).catch((error: unknown) => {
    log.warn("pipeline clip object cleanup failed", {
      clipId,
      key: leaf.key,
      error: error instanceof Error ? error.message : String(error),
    });
  });
};

// container and codec the browser can actually play
const browserPlayableOf = (codec: string | null, container: string | null): boolean => {
  if (!codec || !container) return false;
  return BROWSER_CONTAINERS.some((name) => container.includes(name)) && BROWSER_CODECS.has(codec);
};

const BROWSER_CODECS = new Set(["h264", "hevc", "h265", "vp8", "vp9", "av1"]);
const BROWSER_CONTAINERS = ["mp4", "webm"];

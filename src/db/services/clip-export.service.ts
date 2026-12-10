// One durable MKV export per clip. The route queues a row; the merge runs
// outside the request and writes the state a polling client reads.

import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { ClipExportJobStatus, ClipExportState } from "../../types/api";
import { env } from "../../config/env";
import { AppError } from "../../lib/error";
import { log } from "../../lib/logger";
import type { DbOrTx } from "../client";
import { mergeClip } from "../../features/recording/jobs/remux";
import { minio } from "../../lib/minio_storage/clients";
import { mintDownloadUrl } from "../../lib/minio_storage/mint";
import { uploadedClipObjectKey } from "../../lib/minio_storage/paths";
import type { videoClip } from "../schema";
import { findVideoClipById } from "../repositories/video-clip.repository";
import {
  findClipExportByClipId,
  findClipExportById,
  listProcessingClipExports,
  markClipExportFailed,
  markClipExportReady,
  startClipExportRecord,
  updateClipExportProgress,
  type ClipExportRow,
} from "../repositories/clip-export.repository";

export type VideoClipRow = typeof videoClip.$inferSelect;

export type ClipExportDeps = {
  mergeClip: typeof mergeClip;
  scratchRoot: (jobId: number) => string;
  // uploaded clips are already one object; copying beats re-merging segments
  copyUploaded: (clip: VideoClipRow) => Promise<{ key: string; sizeBytes: number }>;
};

// flow: source object > exports copy under the same stem
const copyUploadedClip = async (clip: VideoClipRow) => {
  const source = uploadedClipObjectKey(
    clip.storageStem ?? "",
    clip.clipId,
    clip.contentType ?? "",
  );
  if (!source) throw new AppError(409, "clip_not_ready", "uploaded clip has no stored object");
  const extension = source.split(".").pop() ?? "mp4";
  const key = `${clip.storageStem}/exports/clip-${clip.clipId}.${extension}`;
  const stream = await minio.getObject(env.BUCKET_MEDIA, source);
  await minio.putObject(env.BUCKET_MEDIA, key, stream, clip.fileSizeBytes ?? undefined, {
    "Content-Type": clip.contentType ?? "video/mp4",
  });
  return { key, sizeBytes: clip.fileSizeBytes ?? 0 };
};

const clipScratchRoot = path.join(os.tmpdir(), "travis-clip-export");

const defaultDeps: ClipExportDeps = {
  mergeClip,
  scratchRoot: (jobId) => path.join(clipScratchRoot, String(jobId)),
  copyUploaded: copyUploadedClip,
};

export const clipExportDeps: ClipExportDeps = { ...defaultDeps };
export const resetClipExportDeps = () => Object.assign(clipExportDeps, defaultDeps);

const waitingExports = new Set<number>();

export const clipExportState = (row: ClipExportRow): ClipExportState => ({
  clipId: row.clipId,
  state: row.status,
  filename: row.filename,
  sizeBytes: row.sizeBytes,
  error: row.error,
  startedAt: row.startedAt.toISOString(),
  finishedAt: row.finishedAt?.toISOString() ?? null,
  progress: row.status === "ready" ? 100 : row.progress,
  queued: row.status === "processing" && waitingExports.has(row.jobId),
});

// flow: claim row > merge > ready or failed > remove this job's scratch only
export const runClipExport = async (
  jobId: number,
  database?: DbOrTx,
): Promise<ClipExportRow | null> => {
  const job = await findClipExportById(jobId, database);
  if (!job || job.status !== "processing") return job;

  const scratch = clipExportDeps.scratchRoot(jobId);
  try {
    const clip = await findVideoClipById(job.clipId, database);
    // uploaded masters skip remux entirely: copy the object and mark ready
    if (clip?.sourceKind === "uploaded") {
      const copied = await clipExportDeps.copyUploaded(clip);
      const filename = copied.key.split("/").pop() ?? `clip-${job.clipId}.mp4`;
      return await markClipExportReady(
        jobId,
        { objectKey: copied.key, filename, sizeBytes: copied.sizeBytes },
        database,
      );
    }
    let lastWriteAt = Date.now();
    const result = await clipExportDeps.mergeClip(job.clipId, scratch, {
      onProgress: async (progress) => {
        const bounded = Math.max(0, Math.min(99, Math.floor(progress)));
        const elapsed = Date.now() - lastWriteAt;
        // guard against no-op writes; updateClipExportProgress enforces lt()
        if (bounded > job.progress && (bounded - job.progress >= 2 || elapsed >= 2_000 || bounded === 99)) {
          await updateClipExportProgress(jobId, bounded, database);
          job.progress = bounded;
          lastWriteAt = Date.now();
        }
      },
    });
    if (result.status === "ok" && result.key) {
      const filename = result.key.split("/").pop() ?? `clip-${job.clipId}.mkv`;
      return await markClipExportReady(
        jobId,
        {
          objectKey: result.key,
          filename,
          sizeBytes: result.sizeBytes,
        },
        database,
      );
    }
    return await markClipExportFailed(
      jobId,
      result.error ?? `merge ${result.status}`,
      database,
    );
  } catch (error) {
    log.error("clip export failed", { jobId, clipId: job.clipId, err: String(error) });
    return markClipExportFailed(jobId, String(error), database);
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch((error) => {
      log.warn("clip export scratch cleanup failed", { scratch, err: String(error) });
    });
  }
};

// ponytail: one worker per app process. Add DB leases before scaling replicas.
let exportTail = Promise.resolve();

// Give one export at a time the worker slot.
const enqueueClipExport = (jobId: number, database?: DbOrTx) => {
  waitingExports.add(jobId);
  exportTail = exportTail.then(async () => {
    waitingExports.delete(jobId);
    await runClipExport(jobId, database);
  }).catch((error) => {
    log.error("clip export worker error", { jobId, err: String(error) });
  });
};

// A ready job keeps its object. A failed job retries the same row.
export const startClipExport = async (
  clipId: number,
  database?: DbOrTx,
): Promise<ClipExportRow> => {
  const existing = await findClipExportByClipId(clipId, database);
  if (existing?.status === "processing" || existing?.status === "ready") {
    return existing;
  }

  const job = await startClipExportRecord(clipId, database);
  if (job) {
    enqueueClipExport(job.jobId, database);
    return job;
  }
  const concurrent = await findClipExportByClipId(clipId, database);
  if (!concurrent) throw new Error(`failed to start clip export for ${clipId}`);
  return concurrent;
};

// Boot only: remove scratch from the stopped worker.
export const cleanupClipExportScratch = async (): Promise<void> => {
  await rm(clipScratchRoot, { recursive: true, force: true });
};

// Restore pending jobs from the database.
export const recoverClipExports = async (database?: DbOrTx): Promise<number> => {
  const jobs = await listProcessingClipExports(database);
  for (const job of jobs) enqueueClipExport(job.jobId, database);
  return jobs.length;
};

export const getClipExport = async (
  clipId: number,
  database?: DbOrTx,
): Promise<ClipExportState | null> => {
  const row = await findClipExportByClipId(clipId, database);
  return row ? clipExportState(row) : null;
};

const JOB_STATUS = {
  processing: "running",
  ready: "done",
  failed: "failed",
} as const;

// flow: job row > client words > percent from state alone
export const getClipExportJobStatus = async (
  jobId: number,
  database?: DbOrTx,
): Promise<ClipExportJobStatus | null> => {
  const job = await findClipExportById(jobId, database);
  if (!job) return null;

  return {
    jobId: job.jobId,
    clipId: job.clipId,
    status: job.status === "processing" && waitingExports.has(jobId)
      ? "queued"
      : JOB_STATUS[job.status],
    progress: job.status === "ready" ? 100 : job.progress,
    error: job.status === "failed" ? (job.error ?? "export failed") : null,
  };
};

// flow: ready row > stored leaf and filename > fresh presigned download URL
export const getClipExportDownload = async (
  clipId: number,
  database?: DbOrTx,
): Promise<{ url: string; filename: string; sizeBytes: number }> => {
  const row = await findClipExportByClipId(clipId, database);
  if (!row) {
    throw new AppError(404, "not_found", `clip ${clipId} has no export`);
  }
  if (row.status !== "ready" || !row.objectKey || !row.filename) {
    throw new AppError(
      409,
      "export_not_ready",
      `clip ${clipId} export is ${row.status}`,
    );
  }

  return {
    url: await mintDownloadUrl(
      env.BUCKET_MEDIA,
      row.objectKey,
      row.filename,
      env.PRESIGN_GET_TTL_SECONDS,
    ),
    filename: row.filename,
    sizeBytes: row.sizeBytes ?? 0,
  };
};

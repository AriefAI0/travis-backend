// Cleanup for abandoned uploads.
// flow: every 10 min > drop stale objects > mark failed/rejected > drop dead
// results > purge drafts idle a day

import { and, eq, inArray, isNull, lte } from "drizzle-orm";

import { db, type DbOrTx } from "../../db/client";
import { result, resultImage, videoClip } from "../../db/schema";
import { log } from "../../lib/logger";
import { minio } from "../../lib/minio_storage/clients";
import { env } from "../../config/env";
import { abortMultipart } from "../../lib/minio_storage/multipart";
import { imageEvidenceLeaves, uploadedClipObjectKey } from "../../lib/minio_storage/paths";
import { purgeUploadedDraft } from "../../db/services/uploaded-result.service";

export const UPLOAD_STALE_MS = 60 * 60 * 1000;
// A draft is a conversation: the sweep only takes one after a full idle day,
// measured from the newest touch on the result or any of its files.
export const DRAFT_STALE_MS = 24 * 60 * 60 * 1000;
export const UPLOAD_SWEEP_INTERVAL_MS = 10 * 60 * 1000;

export type UploadSweepCounts = { clips: number; images: number; results: number };

// Ids of submitted (non-draft) results: only their children age out in an hour.
const submittedResultIds = (database: DbOrTx) =>
  database
    .select({ resultId: result.resultId })
    .from(result)
    .where(and(eq(result.isDraft, false), isNull(result.sessionId)));

// Object removal is best effort: a missing object is the normal case after a
// failed PUT, so a storage error must not keep the row pending forever.
const removeObject = async (bucket: string, key: string) => {
  try {
    await minio.removeObject(bucket, key);
  } catch (error) {
    log.warn("upload sweep remove failed", { bucket, key, err: String(error) });
  }
};

// Abort is best effort too; MinIO drops an abandoned multipart on its own.
const abortIfMultipart = async (bucket: string, key: string, uploadId: string | null) => {
  if (!uploadId) return;
  try {
    await abortMultipart(bucket, key, uploadId);
  } catch (error) {
    log.warn("upload sweep abort failed", { bucket, key, err: String(error) });
  }
};

// Clean abandoned uploads and results whose every asset failed.
export const sweepStaleUploads = async (
  now: Date = new Date(),
  database: DbOrTx = db,
): Promise<UploadSweepCounts> => {
  const cutoff = new Date(now.getTime() - UPLOAD_STALE_MS);
  const counts: UploadSweepCounts = { clips: 0, images: 0, results: 0 };
  const submittedIds = (await submittedResultIds(database)).map((row) => row.resultId);

  // stale pending clips > abort multipart > drop object > mark failed
  // (draft children are skipped: the draft pass below owns them)
  const staleClips = await database
    .select()
    .from(videoClip)
    .where(
      and(
        eq(videoClip.sourceKind, "uploaded"),
        eq(videoClip.uploadStatus, "pending"),
        lte(videoClip.lastUpdatedAt, cutoff),
        submittedIds.length === 0
          ? inArray(videoClip.resultId, [-1])
          : inArray(videoClip.resultId, submittedIds),
      ),
    );

  for (const clip of staleClips) {
    const leaf = uploadedClipObjectKey(clip.storageStem ?? "", clip.clipId, clip.contentType ?? "");
    if (leaf) {
      await abortIfMultipart(env.BUCKET_MEDIA, leaf, clip.multipartUploadId);
      await removeObject(env.BUCKET_MEDIA, leaf);
    }
    await database
      .update(videoClip)
      .set({ uploadStatus: "failed", multipartUploadId: null, lastUpdatedAt: now })
      .where(eq(videoClip.clipId, clip.clipId));
    counts.clips += 1;
  }

  // stale pending images > drop object > mark rejected
  // (same draft exclusion as clips)
  const staleImages = await database
    .select()
    .from(resultImage)
    .where(
      and(
        eq(resultImage.status, "pending"),
        lte(resultImage.lastUpdatedAt, cutoff),
        submittedIds.length === 0
          ? inArray(resultImage.resultId, [-1])
          : inArray(resultImage.resultId, submittedIds),
      ),
    );

  for (const image of staleImages) {
    const leaf = imageEvidenceLeaves(
      image.storageStem,
      image.imageId,
      image.contentType,
    ).raw;
    await removeObject(leaf.bucket, leaf.key);
    await database
      .update(resultImage)
      .set({ status: "rejected", lastUpdatedAt: now })
      .where(eq(resultImage.imageId, image.imageId));
    counts.images += 1;
  }

  // submitted sessionless results with every asset dead and nothing new for a grace hour
  const candidates = await database
    .select({ resultId: result.resultId })
    .from(result)
    .where(
      and(
        isNull(result.sessionId),
        eq(result.isDraft, false),
        lte(result.updatedAt, cutoff),
      ),
    );

  for (const { resultId } of candidates) {
    const clips = await database
      .select({ uploadStatus: videoClip.uploadStatus })
      .from(videoClip)
      .where(eq(videoClip.resultId, resultId));
    const images = await database
      .select({ status: resultImage.status })
      .from(resultImage)
      .where(eq(resultImage.resultId, resultId));

    const assets = clips.length + images.length;
    const dead =
      clips.every((clip) => clip.uploadStatus === "failed") &&
      images.every((image) => image.status === "rejected");
    if (assets === 0 || !dead) continue;

    await database.delete(result).where(eq(result.resultId, resultId));
    counts.results += 1;
  }

  // drafts idle a full day: purge objects + rows together, best effort per
  // object; the row delete is what matters
  const draftCutoff = new Date(now.getTime() - DRAFT_STALE_MS);
  const drafts = await database
    .select({ resultId: result.resultId, updatedAt: result.updatedAt })
    .from(result)
    .where(eq(result.isDraft, true));

  for (const { resultId, updatedAt } of drafts) {
    const touched = await Promise.all([
      database
        .select({ at: videoClip.lastUpdatedAt })
        .from(videoClip)
        .where(eq(videoClip.resultId, resultId))
        .then((rows) => rows.map((row) => row.at.getTime())),
      database
        .select({ at: resultImage.lastUpdatedAt })
        .from(resultImage)
        .where(eq(resultImage.resultId, resultId))
        .then((rows) => rows.map((row) => row.at.getTime())),
    ]);
    const lastTouch = Math.max(updatedAt.getTime(), ...touched[0], ...touched[1]);
    if (lastTouch > draftCutoff.getTime()) continue;

    try {
      await purgeUploadedDraft({ resultId }, database);
      counts.results += 1;
    } catch (error) {
      log.warn("upload sweep draft purge failed", { resultId, err: String(error) });
    }
  }

  log.info("upload sweep", counts);
  return counts;
};

// boot timer; one failed pass never stops the next
export const startUploadSweep = (intervalMs: number = UPLOAD_SWEEP_INTERVAL_MS) => {
  const timer = setInterval(() => {
    void sweepStaleUploads().catch((err) =>
      log.error("upload sweep failed", { err: String(err) }),
    );
  }, intervalMs);
  timer.unref?.();
  return timer;
};

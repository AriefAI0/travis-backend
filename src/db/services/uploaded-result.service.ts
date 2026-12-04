import { env } from "../../config/env";
import type { Caller } from "../../lib/caller";
import { AppError, notFound } from "../../lib/error";
import { VideoProbeError, probeUploadedVideo } from "../../lib/ffmpeg";
import { log } from "../../lib/logger";
import {
  PRESIGN_PUT_TTL_SECONDS,
  mintDownloadUrl,
  mintGetUrl,
  mintPutUrl,
} from "../../lib/minio_storage/mint";
import {
  abortMultipart,
  completeMultipart,
  initiateMultipart,
  listMultipartParts,
  mintPartUrl,
  partSizeFor,
  type UploadedPart,
} from "../../lib/minio_storage/multipart";
import { minio } from "../../lib/minio_storage/clients";
import {
  imageEvidenceLeaves,
  uploadedClipLeaf,
  uploadedClipObjectKey,
  uploadedResultStem,
  videoExtension,
} from "../../lib/minio_storage/paths";
import { MAX_ADMIN_IMAGE_BYTES } from "../../lib/minio_storage/result-image-objects";
import type { InspectionTypeCode } from "../../types/api";
import { db, type DbOrTx } from "../client";
import { findProjectById } from "../repositories/project.repository";
import {
  createResultRecord,
  deleteResultById,
  findResultById,
  updateResultById,
} from "../repositories/result.repository";
import {
  createVideoClipRecord,
  deleteVideoClipById,
  findVideoClipById,
  listVideoClipRecordsByResultId,
  updateVideoClipById,
} from "../repositories/video-clip.repository";
import {
  listAllResultImageRecordsByResultId,
} from "../repositories/result-image.repository";
import { enqueueClipStill } from "../../features/recording/jobs/thumbnails";
import { writeAudit } from "./audit.service";
import { getCurrentInspectionForm } from "./inspection-form.service";
import { resolveInspectionTarget } from "./inspection.service";
import { createAdminImageUploadTicket } from "./result-image.service";
import { mintTimelineThumbnailUrl } from "./result-media.service";
import { parseInspectionPayload, writeTypedDetail } from "./result.service";
import { resolveTargetLabel } from "./task-structure.service";

// whole files at or below this size go up as one signed PUT; above it the
// client uses S3 multipart through the parts route
const SINGLE_PUT_MAX_BYTES = 64 * 1024 * 1024;
const PUT_TTL_SECONDS = 900;

export type UploadedFileInput = {
  fileName: string;
  contentType: string;
  fileSizeBytes: number;
};

export type CreateUploadedResultInput = {
  projectId: number;
  target: { kind: "description" | "part_code"; id: number };
  inspectionTypeCode: InspectionTypeCode;
  resultClass: "normal" | "anomaly";
  remarks?: string | null;
  payload?: unknown;
  customValues?: Record<string, unknown>;
  clips: UploadedFileInput[];
  images: UploadedFileInput[];
};

export type UploadedClipTicket =
  | { clipId: number; fileName: string; mode: "single"; url: string; expiresAt: string }
  | {
      clipId: number;
      fileName: string;
      mode: "multipart";
      uploadId: string;
      partSize: number;
    };

export type CreateUploadedResultOutput = {
  resultId: number;
  clips: UploadedClipTicket[];
  images: { imageId: number; url: string; expiresAt: string }[];
};

// stem input needs the persisted row: result id and createdAt come from the db
const stemInputFor = async (
  resultRow: { resultId: number; createdAt: Date; descriptionId: number | null; partCodeId: number | null },
  project: { displayNumber: number; title: string },
  database?: DbOrTx,
) => ({
  projectNumber: project.displayNumber,
  projectTitle: project.title,
  uploadedAt: resultRow.createdAt,
  resultId: resultRow.resultId,
  itemLabel: await resolveTargetLabel(resultRow, database),
});

// one clip's upload ticket: single PUT below the cut, multipart above it
const mintClipTicket = async (
  clip: {
    clipId: number;
    contentType: string | null;
    fileSizeBytes: number | null;
    originalFileName: string | null;
  },
  stemInput: Awaited<ReturnType<typeof stemInputFor>>,
  database?: DbOrTx,
): Promise<UploadedClipTicket> => {
  const leaf = uploadedClipLeaf({
    ...stemInput,
    clipId: clip.clipId,
    contentType: clip.contentType ?? "",
  });
  if (!leaf) {
    throw new AppError(400, "validation_error", `unsupported contentType ${clip.contentType}`);
  }
  const fileName = clip.originalFileName ?? leaf.key.slice(leaf.key.lastIndexOf("/") + 1);

  if (clip.fileSizeBytes !== null && clip.fileSizeBytes <= SINGLE_PUT_MAX_BYTES) {
    return {
      clipId: clip.clipId,
      fileName,
      mode: "single",
      url: await mintPutUrl(leaf.bucket, leaf.key),
      expiresAt: new Date(Date.now() + PUT_TTL_SECONDS * 1000).toISOString(),
    };
  }

  const uploadId = await initiateMultipart(leaf.bucket, leaf.key, clip.contentType ?? "");
  await updateVideoClipById(clip.clipId, { multipartUploadId: uploadId }, database);
  return {
    clipId: clip.clipId,
    fileName,
    mode: "multipart",
    uploadId,
    partSize: partSizeFor(clip.fileSizeBytes ?? 0),
  };
};

// flow: project > target match > form > draft row + clip stubs + audit, one
// tx > presigned tickets outside it. The payload is not validated yet — that
// is Submit's job, so the dialog can open with files still uploading.
export const createUploadedResult = async (
  input: CreateUploadedResultInput,
  caller: Caller,
  database?: DbOrTx,
): Promise<CreateUploadedResultOutput> => {
  const project = await findProjectById(input.projectId, caller.organizationId, database);
  if (!project) throw notFound("Project");

  // the one cap zod cannot express as a 413
  for (const image of input.images) {
    if (image.fileSizeBytes > MAX_ADMIN_IMAGE_BYTES) {
      throw new AppError(
        413,
        "payload_too_large",
        `image ${image.fileName} exceeds ${MAX_ADMIN_IMAGE_BYTES} bytes`,
      );
    }
  }

  const write = async (tx: DbOrTx) => {
    const descriptionId = input.target.kind === "description" ? input.target.id : undefined;
    const partCodeId = input.target.kind === "part_code" ? input.target.id : undefined;
    const target = await resolveInspectionTarget({ descriptionId, partCodeId }, tx);
    if (target.projectId !== project.projectId) {
      throw new AppError(400, "target_project_mismatch", "target belongs to another project");
    }

    const form = await getCurrentInspectionForm(project.projectId, input.inspectionTypeCode, tx);
    const now = new Date();

    const resultRow = await createResultRecord(
      {
        projectId: project.projectId,
        sessionId: null,
        descriptionId: target.descriptionId,
        partCodeId: target.partCodeId,
        inspectionTypeCode: input.inspectionTypeCode,
        resultClass: input.resultClass,
        isDraft: true,
        layer: null,
        displayNumber: null,
        masterStartMs: now.getTime(),
        masterEndMs: now.getTime(),
        inspectionFormId: form.inspectionFormId,
        remarks: input.remarks?.trim() || null,
        customValues: input.customValues ?? null,
        submittedPayload: input.payload ?? null,
      },
      tx,
    );
    if (!resultRow) throw new Error("result insert returned no row");

    // the stem needs the result id and createdAt, so it is built after insert
    const stemInput = await stemInputFor(resultRow, project, tx);

    const clips = [];
    for (const clip of input.clips) {
      if (!videoExtension(clip.contentType)) {
        throw new AppError(400, "validation_error", `unsupported contentType ${clip.contentType}`);
      }
      const clipRow = await createVideoClipRecord(
        {
          resultId: resultRow.resultId,
          sessionId: null,
          sourceKind: "uploaded",
          storageStem: uploadedResultStem(stemInput),
          contentType: clip.contentType,
          fileSizeBytes: clip.fileSizeBytes,
          originalFileName: clip.fileName,
          uploadStatus: "pending",
          startOffsetMs: 0,
        },
        tx,
      );
      if (!clipRow) throw new Error("video clip insert returned no row");
      clips.push(clipRow);
    }

    await writeAudit(
      {
        organizationId: caller.organizationId,
        userId: caller.userId,
        action: "create",
        resourceType: "Result",
        resourceId: resultRow.resultId,
        after: resultRow,
      },
      tx,
    );

    return { resultId: resultRow.resultId, stemInput, clips };
  };

  const { resultId, stemInput, clips } = database
    ? await write(database)
    : await db.transaction(write);

  // minting is network I/O, so it stays outside the transaction
  const clipTickets: UploadedClipTicket[] = [];
  for (const clip of clips) {
    clipTickets.push(await mintClipTicket(clip, stemInput, database));
  }

  const imageTickets = [];
  for (const image of input.images) {
    const ticket = await createAdminImageUploadTicket(
      { resultId, contentType: image.contentType },
      caller,
      database,
    );
    imageTickets.push({
      imageId: ticket.imageId,
      url: ticket.url,
      expiresAt: new Date(Date.now() + ticket.expiresInSeconds * 1000).toISOString(),
    });
  }

  return { resultId, clips: clipTickets, images: imageTickets };
};

// flow: clip > result > org-scoped project > uploaded leaf
const loadUploadedClip = async (clipId: number, caller: Caller, database?: DbOrTx) => {
  const clip = await findVideoClipById(clipId, database);
  if (!clip) throw notFound("Clip");

  const resultRow = await findResultById(clip.resultId, database);
  if (!resultRow) throw notFound("Clip");

  const project = await findProjectById(resultRow.projectId, caller.organizationId, database);
  if (!project) throw notFound("Clip");

  const leaf = uploadedClipLeaf({
    ...(await stemInputFor(resultRow, project, database)),
    clipId: clip.clipId,
    contentType: clip.contentType ?? "",
  });

  return { clip, leaf };
};

export type FinalizeUploadedClipOutput = {
  clipId: number;
  uploadStatus: "ready";
  durationMs: number;
  browserPlayable?: boolean;
  contentType: string | null;
};

// Chromium can decode these codecs in an MP4/WebM container
const BROWSER_CODECS = new Set(["h264", "hevc", "h265", "vp8", "vp9", "av1"]);
const BROWSER_CONTAINERS = ["mp4", "webm"];

// ffprobe verdict: playable only when container and codec both pass
const browserPlayableOf = (codec: string | null, container: string | null): boolean => {
  if (!codec || !container) return false;
  const knownContainer = BROWSER_CONTAINERS.some((name) => container.includes(name));
  return knownContainer && BROWSER_CODECS.has(codec);
};

// flow: uploaded pending clip > complete multipart > stat > size > probe >
// ready + browser verdict + still job
export const finalizeUploadedClip = async (
  clipId: number,
  parts: UploadedPart[],
  caller: Caller,
  database?: DbOrTx,
): Promise<FinalizeUploadedClipOutput> => {
  const { clip, leaf } = await loadUploadedClip(clipId, caller, database);
  if (clip.sourceKind !== "uploaded") {
    throw new AppError(409, "wrong_state", "only uploaded clips can be finalized");
  }
  if (clip.uploadStatus === "ready") {
    return {
      clipId,
      uploadStatus: "ready",
      durationMs: clip.endOffsetMs ?? 0,
      contentType: clip.contentType,
    };
  }
  if (clip.uploadStatus === "failed") {
    throw new AppError(409, "clip_corrupt", "this clip already failed its upload check");
  }
  if (!leaf) {
    throw new AppError(400, "validation_error", `unsupported contentType ${clip.contentType}`);
  }

  if (clip.multipartUploadId) {
    // resume may send only the missing parts: merge with what MinIO already holds
    const listed = await listMultipartParts(leaf.bucket, leaf.key, clip.multipartUploadId).catch(
      () => [],
    );
    const merged = new Map(listed.map((part) => [part.part, part.etag]));
    for (const part of parts) merged.set(part.partNumber, part.etag);
    if (merged.size === 0) {
      throw new AppError(400, "validation_error", "parts are required for a multipart clip");
    }
    await completeMultipart(
      leaf.bucket,
      leaf.key,
      clip.multipartUploadId,
      Array.from(merged, ([partNumber, etag]) => ({ partNumber, etag: etag ?? "" })),
    );
  }

  const stat = await minio.statObject(leaf.bucket, leaf.key).catch(() => null);
  if (!stat) {
    throw new AppError(409, "clip_not_uploaded", "the clip object was never uploaded");
  }
  if (clip.fileSizeBytes !== null && stat.size !== clip.fileSizeBytes) {
    throw new AppError(
      409,
      "size_mismatch",
      `expected ${clip.fileSizeBytes} bytes, stored ${stat.size}`,
    );
  }

  let probe;
  try {
    probe = await probeUploadedVideo(await mintGetUrl(leaf.bucket, leaf.key));
  } catch (error) {
    await updateVideoClipById(clipId, { uploadStatus: "failed" }, database);
    log.error("uploaded clip probe failed", {
      clipId,
      detail: error instanceof VideoProbeError ? error.detail : String(error),
    });
    throw new AppError(409, "clip_corrupt", "the uploaded clip could not be decoded");
  }

  const durationMs = Math.max(1, Math.round(probe.durationSec * 1000));
  await updateVideoClipById(
    clipId,
    {
      startOffsetMs: 0,
      endOffsetMs: durationMs,
      uploadStatus: "ready",
      multipartUploadId: null,
      browserPlayable: browserPlayableOf(probe.videoCodec, probe.container),
    },
    database,
  );
  enqueueClipStill(clipId);

  return {
    clipId,
    uploadStatus: "ready",
    durationMs,
    browserPlayable: browserPlayableOf(probe.videoCodec, probe.container),
    contentType: clip.contentType,
  };
};

// flow: in-progress multipart upload > fresh signed urls per requested part
export const mintUploadedClipParts = async (
  clipId: number,
  partNumbers: number[],
  caller: Caller,
  database?: DbOrTx,
) => {
  const { clip, leaf } = await loadUploadedClip(clipId, caller, database);
  if (!leaf || clip.sourceKind !== "uploaded" || !clip.multipartUploadId) {
    throw new AppError(409, "wrong_state", "clip is not an in-progress multipart upload");
  }
  if (clip.uploadStatus !== "pending") {
    throw new AppError(409, "wrong_state", "clip upload already finished");
  }

  return {
    parts: await Promise.all(
      partNumbers.map(async (partNumber) => ({
        partNumber,
        url: await mintPartUrl(leaf.bucket, leaf.key, clip.multipartUploadId!, partNumber),
      })),
    ),
  };
};

// Playback URL for a finished upload, drafts included: the dialog previews
// before Submit. `download` names the file the browser saves.
export const getUploadedClipPlayUrl = async (
  clipId: number,
  caller: Caller,
  database?: DbOrTx,
  options: { download?: boolean } = {},
) => {
  const { clip, leaf } = await loadUploadedClip(clipId, caller, database);
  if (!leaf || clip.sourceKind !== "uploaded") {
    throw new AppError(409, "clip_not_ready", "clip is not an uploaded file");
  }
  if (clip.uploadStatus !== "ready") {
    throw new AppError(409, "clip_not_ready", "clip upload has not finished");
  }

  const TTL_SECONDS = 24 * 60 * 60;
  const fileName = clip.originalFileName ?? `clip-${clipId}`;
  const url = options.download
    ? await mintDownloadUrl(leaf.bucket, leaf.key, fileName, TTL_SECONDS)
    : await mintGetUrl(leaf.bucket, leaf.key, TTL_SECONDS);

  return {
    url,
    expiresAt: new Date(Date.now() + TTL_SECONDS * 1000).toISOString(),
    durationMs: clip.endOffsetMs ?? 0,
    contentType: clip.contentType,
    fileSizeBytes: clip.fileSizeBytes,
    // whole files play natively; segmented live recordings stay on HLS
    playback: "native" as const,
    browserPlayable: clip.browserPlayable === true,
    originalFileName: fileName,
  };
};

const putExpiresAt = (): string =>
  new Date(Date.now() + PRESIGN_PUT_TTL_SECONDS * 1000).toISOString();

// Draft state read: every clip and image with its status, plus fresh tickets
// for the rows still pending. The dialog polls this for server thumbnails.
export const getUploadedResultState = async (
  resultId: number,
  caller: Caller,
  database?: DbOrTx,
) => {
  const resultRow = await findResultById(resultId, database);
  if (!resultRow) throw notFound("Result");

  const project = await findProjectById(resultRow.projectId, caller.organizationId, database);
  if (!project) throw notFound("Result");

  const [clips, images, stemInput] = await Promise.all([
    listVideoClipRecordsByResultId(resultId, database),
    listAllResultImageRecordsByResultId(resultId, database),
    stemInputFor(resultRow, project, database),
  ]);

  const clipRows: Array<{
    clipId: number;
    fileName: string;
    uploadStatus: string;
    thumbnailStatus: "pending" | "ready" | "failed";
    thumbnailUrl: string | null;
  }> = [];
  const imageRows: Array<{ imageId: number; fileName: string; status: string }> = [];
  const tickets: unknown[] = [];

  for (const clip of clips) {
    if (clip.sourceKind !== "uploaded") continue;
    const leaf = uploadedClipLeaf({
      ...stemInput,
      clipId: clip.clipId,
      contentType: clip.contentType ?? "",
    });
    if (!leaf) continue;
    const fileName = clip.originalFileName ?? leaf.key.slice(leaf.key.lastIndexOf("/") + 1);

    const thumbnailStatus = clip.thumbnailKey ? ("ready" as const) : ("pending" as const);
    clipRows.push({
      clipId: clip.clipId,
      fileName,
      uploadStatus: clip.uploadStatus,
      thumbnailStatus,
      thumbnailUrl: await mintTimelineThumbnailUrl(clip.thumbnailKey),
    });

    // only a still-pending row needs a fresh upload ticket
    if (clip.uploadStatus !== "pending") continue;

    if (clip.multipartUploadId) {
      const partSize = partSizeFor(clip.fileSizeBytes ?? 0);
      const totalParts = Math.ceil((clip.fileSizeBytes ?? 0) / partSize);
      const listed = await listMultipartParts(
        leaf.bucket,
        leaf.key,
        clip.multipartUploadId,
      ).catch(() => []);
      const uploaded = new Set(listed.map((part) => part.part));
      const missing = Array.from({ length: totalParts }, (_, index) => index + 1).filter(
        (partNumber) => !uploaded.has(partNumber),
      );

      tickets.push({
        kind: "clip",
        clipId: clip.clipId,
        fileName,
        uploadId: clip.multipartUploadId,
        partSize,
        fileSizeBytes: clip.fileSizeBytes ?? 0,
        parts: await Promise.all(
          missing.map(async (partNumber) => ({
            partNumber,
            url: await mintPartUrl(
              leaf.bucket,
              leaf.key,
              clip.multipartUploadId!,
              partNumber,
            ),
          })),
        ),
      });
      continue;
    }

    tickets.push({
      kind: "clip",
      clipId: clip.clipId,
      fileName,
      mode: "single",
      url: await mintPutUrl(leaf.bucket, leaf.key),
      expiresAt: putExpiresAt(),
    });
  }

  for (const image of images) {
    const leaf = imageEvidenceLeaves(image.storageStem, image.imageId, image.contentType).raw;
    const fileName = leaf.key.slice(leaf.key.lastIndexOf("/") + 1);
    imageRows.push({ imageId: image.imageId, fileName, status: image.status });
    if (image.status !== "pending") continue;
    tickets.push({
      kind: "image",
      imageId: image.imageId,
      fileName,
      url: await mintPutUrl(leaf.bucket, leaf.key),
      expiresAt: putExpiresAt(),
    });
  }

  return {
    resultId,
    isDraft: resultRow.isDraft,
    inspectionTypeCode: resultRow.inspectionTypeCode,
    clips: clipRows,
    images: imageRows,
    tickets,
  };
};

/* =========================================================
   DRAFT OPERATIONS — add clip, remove clip, submit, discard
========================================================= */

// flow: result > org check > draft check > clip stub > ticket
export const addUploadedClipToDraft = async (
  resultId: number,
  input: UploadedFileInput,
  caller: Caller,
  database?: DbOrTx,
): Promise<UploadedClipTicket> => {
  const { resultRow, project } = await loadUploadedDraft(resultId, caller, database);
  if (!videoExtension(input.contentType)) {
    throw new AppError(400, "validation_error", `unsupported contentType ${input.contentType}`);
  }

  const stemInput = await stemInputFor(resultRow, project, database);
  const clipRow = await createVideoClipRecord(
    {
      resultId,
      sessionId: null,
      sourceKind: "uploaded",
      storageStem: uploadedResultStem(stemInput),
      contentType: input.contentType,
      fileSizeBytes: input.fileSizeBytes,
      originalFileName: input.fileName,
      uploadStatus: "pending",
      startOffsetMs: 0,
    },
    database,
  );
  if (!clipRow) throw new Error("video clip insert returned no row");

  // bump the parent so the sweep sees fresh activity on this draft
  await updateResultById(resultId, {}, database);
  return mintClipTicket(clipRow, stemInput, database);
};

// flow: clip > draft parent > abort multipart > drop object + thumb > drop row
export const removeUploadedClipFromDraft = async (
  clipId: number,
  caller: Caller,
  database?: DbOrTx,
) => {
  const { clip, leaf } = await loadUploadedClip(clipId, caller, database);
  await requireDraftParent(clip.resultId, caller, database);

  if (clip.multipartUploadId && leaf) {
    await abortMultipart(leaf.bucket, leaf.key, clip.multipartUploadId).catch(() => {});
  }
  if (leaf) {
    await minio.removeObject(leaf.bucket, leaf.key).catch(() => {});
  }
  if (clip.thumbnailKey) {
    await minio.removeObject(env.BUCKET_MEDIA, clip.thumbnailKey).catch(() => {});
  }

  await deleteVideoClipById(clipId, database);
  await updateResultById(clip.resultId, {}, database);
  return { clipId };
};

// flow: draft > every file ready > validate payload > typed detail > flip
export const submitUploadedResult = async (
  resultId: number,
  input: {
    payload: unknown;
    remarks?: string | null;
    customValues?: Record<string, unknown>;
    resultClass?: "normal" | "anomaly";
  },
  caller: Caller,
  database?: DbOrTx,
) => {
  const { resultRow } = await loadUploadedDraft(resultId, caller, database);

  const clips = (await listVideoClipRecordsByResultId(resultId, database)).filter(
    (clip) => clip.sourceKind === "uploaded",
  );
  const images = await listAllResultImageRecordsByResultId(resultId, database);

  if (clips.length + images.length === 0) {
    throw new AppError(400, "no_files", "at least one clip or image is required");
  }
  const unreadyClip = clips.find((clip) => clip.uploadStatus !== "ready");
  if (unreadyClip) {
    throw new AppError(
      400,
      "files_not_ready",
      `clip ${unreadyClip.originalFileName ?? unreadyClip.clipId} is still uploading`,
    );
  }
  const unreadyImage = images.find((image) => image.status !== "ready");
  if (unreadyImage) {
    throw new AppError(400, "files_not_ready", "an image is still uploading");
  }

  // validation happens here: create deliberately skipped it for the draft
  const data = parseInspectionPayload(resultRow.inspectionTypeCode, input.payload, resultId);

  const run = async (tx: DbOrTx) => {
    await writeTypedDetail(resultRow.inspectionTypeCode, input.payload, resultId, tx);
    const submitted = await updateResultById(
      resultId,
      {
        isDraft: false,
        resultClass: input.resultClass ?? resultRow.resultClass,
        remarks: input.remarks?.trim() || null,
        customValues: input.customValues ?? null,
        submittedPayload: input.payload ?? null,
      },
      tx,
    );
    await writeAudit(
      {
        organizationId: caller.organizationId,
        userId: caller.userId,
        action: "modify",
        resourceType: "Result",
        resourceId: resultId,
        before: resultRow,
        after: submitted,
      },
      tx,
    );
    return submitted;
  };

  return database ? run(database) : db.transaction(run);
};

// flow: draft > abort multiparts > drop every object > drop row (cascades)
export const discardUploadedDraft = async (
  resultId: number,
  caller: Caller,
  database?: DbOrTx,
) => {
  const { resultRow } = await loadUploadedDraft(resultId, caller, database);
  const removed = await purgeUploadedDraft(resultRow, database);
  await writeAudit(
    {
      organizationId: caller.organizationId,
      userId: caller.userId,
      action: "remove",
      resourceType: "Result",
      resourceId: resultId,
      before: resultRow,
    },
    database ?? db,
  );
  return removed;
};

// Shared with the sweep: drops a draft's objects and rows without a caller.
// Best effort per object — a missing object is the normal case after a
// discarded upload, and a storage error must not keep the row alive.
export const purgeUploadedDraft = async (
  resultRow: { resultId: number },
  database?: DbOrTx,
) => {
  const clips = (await listVideoClipRecordsByResultId(resultRow.resultId, database)).filter(
    (clip) => clip.sourceKind === "uploaded",
  );
  const images = await listAllResultImageRecordsByResultId(resultRow.resultId, database);

  for (const clip of clips) {
    const key = uploadedClipObjectKey(clip.storageStem ?? "", clip.clipId, clip.contentType ?? "");
    if (key && clip.multipartUploadId) {
      await abortMultipart(env.BUCKET_MEDIA, key, clip.multipartUploadId).catch(() => {});
    }
    if (key) {
      await minio.removeObject(env.BUCKET_MEDIA, key).catch(() => {});
    }
    if (clip.thumbnailKey) {
      await minio.removeObject(env.BUCKET_MEDIA, clip.thumbnailKey).catch(() => {});
    }
  }

  for (const image of images) {
    const leaves = imageEvidenceLeaves(image.storageStem, image.imageId, image.contentType);
    await minio.removeObject(leaves.raw.bucket, leaves.raw.key).catch(() => {});
    if (image.hasAnnotated) {
      await minio.removeObject(leaves.annotated.bucket, leaves.annotated.key).catch(() => {});
    }
  }

  await deleteResultById(resultRow.resultId, database);
  return { resultId: resultRow.resultId, clips: clips.length, images: images.length };
};

// draft guard: 404 for another-org rows, 409 once submitted
const loadUploadedDraft = async (resultId: number, caller: Caller, database?: DbOrTx) => {
  const resultRow = await findResultById(resultId, database);
  if (!resultRow) throw notFound("Result");
  const project = await findProjectById(resultRow.projectId, caller.organizationId, database);
  if (!project) throw notFound("Result");
  if (!resultRow.isDraft) {
    throw new AppError(409, "not_a_draft", "result has already been submitted");
  }
  return { resultRow, project };
};

// clip row parent must still be a draft
const requireDraftParent = async (resultId: number, caller: Caller, database?: DbOrTx) => {
  await loadUploadedDraft(resultId, caller, database);
};

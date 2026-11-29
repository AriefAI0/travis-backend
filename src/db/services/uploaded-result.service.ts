import type { Caller } from "../../lib/caller";
import { AppError, notFound } from "../../lib/error";
import { VideoProbeError, probeUploadedVideo } from "../../lib/ffmpeg";
import { log } from "../../lib/logger";
import {
  PRESIGN_PUT_TTL_SECONDS,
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
import { minio } from "../../lib/minio_storage/clients";
import {
  imageEvidenceLeaves,
  uploadedClipLeaf,
  uploadedResultStem,
  videoExtension,
} from "../../lib/minio_storage/paths";
import { MAX_ADMIN_IMAGE_BYTES } from "../../lib/minio_storage/result-image-objects";
import type { InspectionTypeCode } from "../../types/api";
import { db, type DbOrTx } from "../client";
import { findProjectById, lockProjectRow } from "../repositories/project.repository";
import {
  createResultRecord,
  findResultById,
  maxResultDisplayNumberByProjectId,
} from "../repositories/result.repository";
import {
  createVideoClipRecord,
  findVideoClipById,
  listPendingUploadedClipsByResultId,
  updateVideoClipById,
} from "../repositories/video-clip.repository";
import { listPendingResultImagesByResultId } from "../repositories/result-image.repository";
import { enqueueClipStill } from "../../features/recording/jobs/thumbnails";
import { writeAudit } from "./audit.service";
import { getCurrentInspectionForm } from "./inspection-form.service";
import { resolveInspectionTarget } from "./inspection.service";
import { createAdminImageUploadTicket } from "./result-image.service";
import { writeTypedDetail } from "./result.service";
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
  payload: unknown;
  customValues?: Record<string, unknown>;
  clips: UploadedFileInput[];
  images: UploadedFileInput[];
};

export type UploadedClipTicket =
  | { clipId: number; mode: "single"; url: string; expiresAt: string }
  | { clipId: number; mode: "multipart"; uploadId: string; partSize: number };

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

// flow: project > target match > form > ordinal > result + clips + detail +
// audit, one tx > presigned tickets outside it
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

    // serialize the project ordinal: max+1 is only safe under this lock
    await lockProjectRow(project.projectId, tx);
    const ordinal = await maxResultDisplayNumberByProjectId(project.projectId, tx);
    const now = new Date();

    const resultRow = await createResultRecord(
      {
        projectId: project.projectId,
        sessionId: null,
        descriptionId: target.descriptionId,
        partCodeId: target.partCodeId,
        inspectionTypeCode: input.inspectionTypeCode,
        resultClass: input.resultClass,
        layer: null,
        masterStartMs: now.getTime(),
        masterEndMs: now.getTime(),
        inspectionFormId: form.inspectionFormId,
        displayNumber: (ordinal ?? 0) + 1,
        remarks: input.remarks?.trim() || null,
        customValues: input.customValues ?? null,
      },
      tx,
    );
    if (!resultRow) throw new Error("result insert returned no row");

    // the stem needs the result id and createdAt, so it is built after insert
    const stemInput = await stemInputFor(resultRow, project, tx);
    const stem = uploadedResultStem(stemInput);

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
          storageStem: stem,
          contentType: clip.contentType,
          fileSizeBytes: clip.fileSizeBytes,
          uploadStatus: "pending",
          startOffsetMs: 0,
        },
        tx,
      );
      if (!clipRow) throw new Error("video clip insert returned no row");
      clips.push(clipRow);
    }

    await writeTypedDetail(input.inspectionTypeCode, input.payload, resultRow.resultId, tx);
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
  const expiresAt = new Date(Date.now() + PUT_TTL_SECONDS * 1000).toISOString();
  const clipTickets: UploadedClipTicket[] = [];
  for (const clip of clips) {
    const leaf = uploadedClipLeaf({
      ...stemInput,
      clipId: clip.clipId,
      contentType: clip.contentType ?? "",
    });
    if (!leaf) {
      throw new AppError(400, "validation_error", `unsupported contentType ${clip.contentType}`);
    }

    if (clip.fileSizeBytes !== null && clip.fileSizeBytes <= SINGLE_PUT_MAX_BYTES) {
      clipTickets.push({
        clipId: clip.clipId,
        mode: "single",
        url: await mintPutUrl(leaf.bucket, leaf.key),
        expiresAt,
      });
      continue;
    }

    const uploadId = await initiateMultipart(leaf.bucket, leaf.key, clip.contentType ?? "");
    await updateVideoClipById(clip.clipId, { multipartUploadId: uploadId }, database);
    clipTickets.push({
      clipId: clip.clipId,
      mode: "multipart",
      uploadId,
      partSize: partSizeFor(clip.fileSizeBytes ?? 0),
    });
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
  contentType: string | null;
};

// flow: uploaded pending clip > complete multipart > stat > size > probe >
// ready + still job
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
    if (parts.length === 0) {
      throw new AppError(400, "validation_error", "parts are required for a multipart clip");
    }
    // resume may send only the missing parts: merge with what MinIO already holds
    const listed = await listMultipartParts(leaf.bucket, leaf.key, clip.multipartUploadId).catch(
      () => [],
    );
    const merged = new Map(listed.map((part) => [part.part, part.etag]));
    for (const part of parts) merged.set(part.partNumber, part.etag);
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
    },
    database,
  );
  enqueueClipStill(clipId);

  return { clipId, uploadStatus: "ready", durationMs, contentType: clip.contentType };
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

// Playback URL for a finished upload; pending rows never leak a 404 link.
export const getUploadedClipPlayUrl = async (
  clipId: number,
  caller: Caller,
  database?: DbOrTx,
) => {
  const { clip, leaf } = await loadUploadedClip(clipId, caller, database);
  if (!leaf || clip.sourceKind !== "uploaded") {
    throw new AppError(409, "clip_not_ready", "clip is not an uploaded file");
  }
  if (clip.uploadStatus !== "ready") {
    throw new AppError(409, "clip_not_ready", "clip upload has not finished");
  }

  const TTL_SECONDS = 24 * 60 * 60;
  return {
    url: await mintGetUrl(leaf.bucket, leaf.key, TTL_SECONDS),
    expiresAt: new Date(Date.now() + TTL_SECONDS * 1000).toISOString(),
    durationMs: clip.endOffsetMs ?? 0,
    contentType: clip.contentType,
  };
};

const putExpiresAt = (): string =>
  new Date(Date.now() + PRESIGN_PUT_TTL_SECONDS * 1000).toISOString();

// Resume read: pending rows plus fresh tickets, never a stale link.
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
    listPendingUploadedClipsByResultId(resultId, database),
    listPendingResultImagesByResultId(resultId, database),
    stemInputFor(resultRow, project, database),
  ]);

  const clipRows: Array<{ clipId: number; fileName: string; uploadStatus: string }> = [];
  const imageRows: Array<{ imageId: number; fileName: string; status: string }> = [];
  const tickets: unknown[] = [];

  for (const clip of clips) {
    const leaf = uploadedClipLeaf({
      ...stemInput,
      clipId: clip.clipId,
      contentType: clip.contentType ?? "",
    });
    if (!leaf) continue;
    const fileName = leaf.key.slice(leaf.key.lastIndexOf("/") + 1);
    clipRows.push({ clipId: clip.clipId, fileName, uploadStatus: clip.uploadStatus });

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
    tickets.push({
      kind: "image",
      imageId: image.imageId,
      fileName,
      url: await mintPutUrl(leaf.bucket, leaf.key),
      expiresAt: putExpiresAt(),
    });
  }

  return { resultId, clips: clipRows, images: imageRows, tickets };
};

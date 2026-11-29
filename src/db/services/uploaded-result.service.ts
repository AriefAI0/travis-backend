import type { Caller } from "../../lib/caller";
import { AppError, notFound } from "../../lib/error";
import { mintPutUrl } from "../../lib/minio_storage/mint";
import { initiateMultipart, partSizeFor } from "../../lib/minio_storage/multipart";
import {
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
  maxResultDisplayNumberByProjectId,
} from "../repositories/result.repository";
import {
  createVideoClipRecord,
  updateVideoClipById,
} from "../repositories/video-clip.repository";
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
      },
      tx,
    );
    if (!resultRow) throw new Error("result insert returned no row");

    // the stem needs the result id and createdAt, so it is built after insert
    const stemInput = {
      projectNumber: project.displayNumber,
      projectTitle: project.title,
      uploadedAt: resultRow.createdAt,
      resultId: resultRow.resultId,
      itemLabel: await resolveTargetLabel(resultRow, tx),
    };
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

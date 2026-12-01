// Server-side half of a direct multipart upload: the app PUTs bytes itself,
// we only initiate, sign part URLs, complete and abort.
// flow: initiate > mint part URLs > app PUTs parts > complete > stat in caller

import { minio } from "./clients";
import { PRESIGN_PUT_TTL_SECONDS } from "./mint";

const MEBI = 1024 * 1024;

export const MIN_PART_SIZE = 16 * MEBI;
export const MAX_PART_SIZE = 5 * 1024 * MEBI;
export const MAX_PARTS = 10_000;

// 16 MiB parts, raised just enough to stay under S3's 10,000-part ceiling
export function partSizeFor(fileSizeBytes: number): number {
  const needed = Math.ceil(fileSizeBytes / MAX_PARTS / MEBI) * MEBI;
  return Math.min(MAX_PART_SIZE, Math.max(MIN_PART_SIZE, needed));
}

// open one upload; the id is the only handle the app needs between calls
export function initiateMultipart(
  bucket: string,
  key: string,
  contentType: string,
): Promise<string> {
  return minio.initiateNewMultipartUpload(bucket, key, { "Content-Type": contentType });
}

// one signed PUT per part; short-lived like every other write URL
export function mintPartUrl(
  bucket: string,
  key: string,
  uploadId: string,
  partNumber: number,
): Promise<string> {
  return minio.presignedUrl("PUT", bucket, key, PRESIGN_PUT_TTL_SECONDS, {
    uploadId,
    partNumber: String(partNumber),
  });
}

export interface UploadedPart {
  partNumber: number;
  etag: string;
}

// assemble the object; S3 rejects an empty part list
// Parts already stored for an upload. The v8 typings keep listParts
// protected on TypedClient although the runtime client has it, and v8
// resolves the plain parts array - there is no { objects } wrapper.
export type ListedPart = { part: number; etag?: string; size?: number };

export async function listMultipartParts(
  bucket: string,
  key: string,
  uploadId: string,
): Promise<ListedPart[]> {
  const client = minio as unknown as {
    listParts(bucket: string, key: string, uploadId: string): Promise<ListedPart[]>;
  };
  return client.listParts(bucket, key, uploadId);
}

export async function completeMultipart(
  bucket: string,
  key: string,
  uploadId: string,
  parts: UploadedPart[],
): Promise<void> {
  if (parts.length === 0) {
    throw new Error("completeMultipartUpload needs at least one part");
  }

  await minio.completeMultipartUpload(
    bucket,
    key,
    uploadId,
    parts.map((part) => ({ part: part.partNumber, etag: part.etag })),
  );
}

// drop an unfinished upload; a second abort finds nothing and that is fine
export async function abortMultipart(
  bucket: string,
  key: string,
  uploadId: string,
): Promise<void> {
  try {
    await minio.abortMultipartUpload(bucket, key, uploadId);
  } catch (err) {
    if ((err as { code?: string }).code === "NoSuchUpload") return;
    throw err;
  }
}

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { minio } from "../../../src/lib/minio_storage/clients";
import {
  completeMultipart,
  listMultipartParts,
  MAX_PART_SIZE,
  MAX_PARTS,
  MIN_PART_SIZE,
  partSizeFor,
} from "../../../src/lib/minio_storage/multipart";

const MEBI = 1024 * 1024;
const GIB = 1024 * MEBI;

// pin the minio v8 runtime shape: listParts resolves the parts array itself.
// Shadow the method on the shared client for this file only - mock.module
// would stay active for the whole run and poison later test files.
const v8Parts = [
  { part: 1, lastModified: new Date("2026-11-30T10:00:00Z"), etag: '"etag-a"', size: 16 * 1024 * 1024 },
  { part: 2, lastModified: new Date("2026-11-30T10:01:00Z"), etag: '"etag-b"', size: 1024 },
];

beforeAll(() => {
  Object.defineProperty(minio, "listParts", {
    value: async () => v8Parts,
    configurable: true,
  });
});

afterAll(() => {
  delete (minio as unknown as { listParts?: unknown }).listParts;
});

describe("part size", () => {
  test("small files take the 16 MiB floor", () => {
    expect(partSizeFor(1)).toBe(MIN_PART_SIZE);
    expect(partSizeFor(64 * MEBI)).toBe(MIN_PART_SIZE);
  });

  // the ceiling is parts, not bytes: a 200 GiB file must still fit 10,000 parts
  test("huge files scale past the floor", () => {
    const part = partSizeFor(200 * GIB);
    expect(part).toBeGreaterThan(MIN_PART_SIZE);
    expect(part).toBeLessThanOrEqual(MAX_PART_SIZE);
  });

  test("every accepted size stays inside the part ceiling", () => {
    for (const size of [1, 64 * MEBI, 200 * GIB, 5 * 1024 * GIB]) {
      const part = partSizeFor(size);
      expect(part % MEBI).toBe(0);
      expect(Math.ceil(size / part)).toBeLessThanOrEqual(MAX_PARTS);
    }
  });
});

describe("list parts", () => {
  // v8 returns the array directly; a re-introduced .objects unwrap
  // resolves undefined and must fail here, not in a 500 on finalize
  test("resolves the plain array minio v8 returns, untouched", async () => {
    const listed = await listMultipartParts("bucket", "clip.mp4", "upload-1");
    expect(listed).toBe(v8Parts);
  });
});

describe("complete", () => {
  test("an empty part list is refused before S3", async () => {
    await expect(completeMultipart("bucket", "key", "upload", [])).rejects.toThrow(
      "at least one part",
    );
  });
});

import { describe, expect, test } from "bun:test";

import {
  completeMultipart,
  MAX_PART_SIZE,
  MAX_PARTS,
  MIN_PART_SIZE,
  partSizeFor,
} from "../../../src/lib/minio_storage/multipart";

const MEBI = 1024 * 1024;
const GIB = 1024 * MEBI;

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

describe("complete", () => {
  test("an empty part list is refused before S3", async () => {
    await expect(completeMultipart("bucket", "key", "upload", [])).rejects.toThrow(
      "at least one part",
    );
  });
});

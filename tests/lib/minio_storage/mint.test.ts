import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { minio } from "../../../src/lib/minio_storage/clients";
import { mintGetUrl, mintShortGetUrl, mintDownloadUrl } from "../../../src/lib/minio_storage/mint";

// capture every presignedUrl call; the fake url embeds what minio would sign
type SignedCall = {
  method: string;
  bucket: string;
  key: string;
  ttl: number;
  requestDate: Date | undefined;
};

const calls: SignedCall[] = [];

// Shadow presignedUrl on the shared client for this file only - mock.module
// would stay active for the whole run and poison later test files.
beforeAll(() => {
  Object.defineProperty(minio, "presignedUrl", {
    value: async (
      method: string,
      bucket: string,
      key: string,
      ttl: number,
      _params?: unknown,
      requestDate?: Date,
    ): Promise<string> => {
      calls.push({ method, bucket, key, ttl, requestDate });
      return `http://minio/${bucket}/${key}?m=${method}&d=${requestDate?.toISOString() ?? "now"}&t=${ttl}`;
    },
    configurable: true,
  });
});

afterAll(() => {
  delete (minio as unknown as { presignedUrl?: unknown }).presignedUrl;
});

// deterministic signing windows need a fixed clock
const T = 1_000_500_000;
const realNow = Date.now;
const setNow = (t: number) => {
  Date.now = () => t;
};
const restoreNow = () => {
  Date.now = realNow;
};

describe("mintGetUrl window bucketing", () => {
  test("same window mints the identical url", async () => {
    setNow(T);
    const a = await mintGetUrl("bucket", "clip.mp4", 600);
    setNow(T + 299_999);
    const b = await mintGetUrl("bucket", "clip.mp4", 600);
    restoreNow();
    expect(a).toBe(b);
  });

  test("next window mints a different url, floored at the window start", async () => {
    setNow(T + 300_001);
    const url = await mintGetUrl("bucket", "clip.mp4", 600);
    restoreNow();
    expect(url).toContain(`d=${new Date(T + 300_000).toISOString()}`);
    expect(url).not.toContain(`d=${new Date(T + 300_001).toISOString()}`);
    expect(url).toContain("t=600");
  });

  test("requestDate floors into the current half-ttl window", async () => {
    setNow(T + 123_456);
    await mintGetUrl("bucket", "clip.mp4", 600);
    restoreNow();
    expect(calls.at(-1)?.requestDate?.getTime()).toBe(T);
  });
});

describe("short and download urls", () => {
  test("pass requestDate through as undefined", async () => {
    const short = await mintShortGetUrl("bucket", "thumb.jpg");
    const download = await mintDownloadUrl("bucket", "file.mp4", "file.mp4", 600);
    expect(short).toContain("t=300");
    expect(short).toContain("d=now");
    expect(download).toContain("d=now");
    expect(calls.at(-1)?.method).toBe("GET");
  });
});

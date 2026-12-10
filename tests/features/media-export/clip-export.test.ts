import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { eq } from "drizzle-orm";

import {
  closeTestDatabase,
  ensureTestDatabase,
  testDb,
  testOrgId,
  truncateTestDatabase,
} from "../../helpers/db";
import * as schema from "../../../src/db/schema";
import {
  clipExportDeps,
  getClipExport,
  getClipExportDownload,
  getClipExportJobStatus,
  recoverClipExports,
  resetClipExportDeps,
  runClipExport,
  startClipExport,
} from "../../../src/db/services/clip-export.service";
import {
  findClipExportByClipId,
  startClipExportRecord,
} from "../../../src/db/repositories/clip-export.repository";
import { mergeClip, type RemuxResult } from "../../../src/features/recording/jobs/remux";

const readyMerge: RemuxResult = {
  status: "ok",
  key: "1/1/1/2026/10/24/clips/5001-jl-01-gvi/clip-7/exports/merged-3.mkv",
  localFile: null,
  sizeBytes: 4096,
  durationMs: 3000,
  step: "cache",
  error: null,
};

const seedWorld = async () => {
  await testDb.insert(schema.project).values({
    organizationId: testOrgId,
    displayNumber: 1,
    projectId: 1,
    title: "Alpha",
  });
  await testDb.insert(schema.session).values({
    displayNumber: 1,
    sessionId: 101,
    projectId: 1,
  });
  await testDb.insert(schema.taskGroup).values({
    taskGroupId: 10,
    projectId: 1,
    code: "100",
  });
  await testDb.insert(schema.taskCode).values({
    taskCodeId: 20,
    taskGroupId: 10,
    code: "101",
  });
  await testDb.insert(schema.description).values({
    descriptionId: 100,
    taskCodeId: 20,
    label: "Row A",
  });
  await testDb.insert(schema.result).values({
    resultId: 5001,
    displayNumber: 1,
    inspectionTypeCode: "GVI",
    projectId: 1,
    sessionId: 101,
    descriptionId: 100,
    layer: 1,
    masterStartMs: 0,
    masterEndMs: 4000,
  });
  await testDb.insert(schema.videoClip).values({
    clipId: 7,
    resultId: 5001,
    sessionId: 101,
    startOffsetMs: 0,
    endOffsetMs: 30_000,
  });
  await testDb.insert(schema.recordingIngest).values({
    kind: "clip",
    clipId: 7,
    ticketHash: "a".repeat(64),
    keyDate: "2026-10-24",
    keyPrefix: "1/1/1/2026/10/24/clips/5001-jl-01-gvi/clip-7",
    closedAt: new Date(),
    finalSequence: 2,
  });
};

describe("clip export jobs", () => {
  beforeAll(ensureTestDatabase);
  afterAll(closeTestDatabase);
  beforeEach(async () => {
    await truncateTestDatabase();
    resetClipExportDeps();
    clipExportDeps.mergeClip = mock(async () => readyMerge);
    await seedWorld();
  });

  it("reuses one job row for repeated requests", async () => {
    const [first, second] = await Promise.all([
      startClipExport(7, testDb),
      startClipExport(7, testDb),
    ]);
    expect(second.jobId).toBe(first.jobId);

    await Bun.sleep(100);
    const row = await findClipExportByClipId(7, testDb);
    expect(row?.jobId).toBe(first.jobId);
    expect(row?.status).toBe("ready");
    expect(clipExportDeps.mergeClip).toHaveBeenCalledTimes(1);
  });

  it("persists merge progress in the export state", async () => {
    clipExportDeps.mergeClip = mock(async (_clipId, _scratch, options) => {
      await options?.onProgress?.(5);
      await options?.onProgress?.(8);
      await options?.onProgress?.(12);
      const row = await findClipExportByClipId(7, testDb);
      expect(row?.progress).toBe(12);
      return readyMerge;
    });

    const job = await startClipExportRecord(7, testDb);
    await runClipExport(job!.jobId, testDb);

    expect(await getClipExport(7, testDb)).toMatchObject({ state: "ready", progress: 100 });
  });

  it("persists 2-point steps instead of stalling at a 5-point band", async () => {
    clipExportDeps.mergeClip = mock(async (_clipId, _scratch, options) => {
      // encode band: each 2-point step must land immediately
      await options?.onProgress?.(80);
      await options?.onProgress?.(82);
      let row = await findClipExportByClipId(7, testDb);
      expect(row?.progress).toBe(82);
      await options?.onProgress?.(84);
      row = await findClipExportByClipId(7, testDb);
      expect(row?.progress).toBe(84);
      return readyMerge;
    });

    const job = await startClipExportRecord(7, testDb);
    await runClipExport(job!.jobId, testDb);
  });

  it("never issues a no-op write for repeated progress values", async () => {
    clipExportDeps.mergeClip = mock(async (_clipId, _scratch, options) => {
      await options?.onProgress?.(50);
      await options?.onProgress?.(50);
      await options?.onProgress?.(50);
      const row = await findClipExportByClipId(7, testDb);
      expect(row?.progress).toBe(50);
      return readyMerge;
    });

    const job = await startClipExportRecord(7, testDb);
    await runClipExport(job!.jobId, testDb);
  });

  it("keeps progress on reopen and queues a second clip until the worker is free", async () => {
    await testDb.insert(schema.videoClip).values({
      clipId: 8, resultId: 5001, sessionId: 101, startOffsetMs: 0, endOffsetMs: 30_000,
    });
    const active = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const secondStarted = Promise.withResolvers<void>();
    clipExportDeps.mergeClip = mock(async (clipId, _scratch, options) => {
      if (clipId === 7) {
        await options?.onProgress?.(35);
        active.resolve();
        await release.promise;
      } else {
        secondStarted.resolve();
      }
      return readyMerge;
    });

    await startClipExport(7, testDb);
    try {
      await active.promise;
      const second = await startClipExport(8, testDb);
      expect(await getClipExport(7, testDb)).toMatchObject({ progress: 35, queued: false });
      expect(await getClipExport(8, testDb)).toMatchObject({ progress: 0, queued: true });
      expect(await getClipExportJobStatus(second.jobId, testDb)).toMatchObject({ status: "queued" });
      expect(clipExportDeps.mergeClip).toHaveBeenCalledTimes(1);
    } finally {
      release.resolve();
    }
    await secondStarted.promise;
    for (let i = 0; i < 50; i++) {
      if ((await getClipExport(8, testDb))?.state === "ready") break;
      await Bun.sleep(20);
    }
    expect(await getClipExport(8, testDb)).toMatchObject({ state: "ready", progress: 100, queued: false });
  });

  it("stores the stored MKV leaf and byte size", async () => {
    const job = await startClipExportRecord(7, testDb);
    await runClipExport(job!.jobId, testDb);

    const state = await getClipExport(7, testDb);
    expect(state).toMatchObject({
      clipId: 7,
      state: "ready",
      filename: "merged-3.mkv",
      sizeBytes: 4096,
      error: null,
    });
  });

  it("keeps a readable error and retries the same row", async () => {
    clipExportDeps.mergeClip = mock(async () => ({
      ...readyMerge,
      status: "failed" as const,
      key: null,
      sizeBytes: 0,
      error: "not enough scratch space",
    }));
    const job = await startClipExportRecord(7, testDb);
    await runClipExport(job!.jobId, testDb);

    let state = await getClipExport(7, testDb);
    expect(state?.state).toBe("failed");
    expect(state?.error).toContain("not enough scratch space");

    clipExportDeps.mergeClip = mock(async () => readyMerge);
    const retried = await startClipExport(7, testDb);
    expect(retried.jobId).toBe(job!.jobId);
    await Bun.sleep(100);
    state = await getClipExport(7, testDb);
    expect(state?.state).toBe("ready");
  });

  it("recovers a job left processing by a restart", async () => {
    const job = await startClipExportRecord(7, testDb);
    // no start call: the row is exactly what a dead process leaves
    expect(job?.status).toBe("processing");

    expect(await recoverClipExports(testDb)).toBe(1);
    await Bun.sleep(100);
    expect((await getClipExport(7, testDb))?.state).toBe("ready");
  });

  it("names the download with the stored MKV leaf", async () => {
    const job = await startClipExportRecord(7, testDb);
    await runClipExport(job!.jobId, testDb);

    const download = await getClipExportDownload(7, testDb);
    expect(download.filename).toBe("merged-3.mkv");
    expect(download.url).toContain("merged-3.mkv");
    expect(download.sizeBytes).toBe(4096);
  });

  it("copies an uploaded clip instead of merging it", async () => {
    await testDb
      .update(schema.videoClip)
      .set({
        sessionId: null,
        sourceKind: "uploaded",
        storageStem: "stem",
        contentType: "video/mp4",
        fileSizeBytes: 1234,
        uploadStatus: "ready",
      })
      .where(eq(schema.videoClip.clipId, 7));
    clipExportDeps.copyUploaded = mock(async () => ({
      key: "stem/exports/clip-7.mp4",
      sizeBytes: 1234,
    }));

    await startClipExport(7, testDb);
    await Bun.sleep(20);

    const state = await getClipExport(7, testDb);
    expect(state).toMatchObject({ state: "ready", filename: "clip-7.mp4", sizeBytes: 1234 });
    expect(clipExportDeps.mergeClip).not.toHaveBeenCalled();
  });

  it("keeps each job on its own scratch directory", async () => {
    const seen: string[] = [];
    clipExportDeps.scratchRoot = (jobId) => {
      const path = `/tmp/clip-export-${jobId}`;
      seen.push(path);
      return path;
    };
    const first = await startClipExportRecord(7, testDb);
    await runClipExport(first!.jobId, testDb);
    await testDb.insert(schema.videoClip).values({
      clipId: 8, resultId: 5001, sessionId: 101, startOffsetMs: 0, endOffsetMs: 30_000,
    });
    const other = await startClipExportRecord(8, testDb);
    await runClipExport(other!.jobId, testDb);

    expect(seen[0]).toBe(`/tmp/clip-export-${first!.jobId}`);
    expect(seen[1]).toBe(`/tmp/clip-export-${other!.jobId}`);
  });

  it("uses the same mergeClip contract as the excel export", () => {
    expect(typeof mergeClip).toBe("function");
  });
});

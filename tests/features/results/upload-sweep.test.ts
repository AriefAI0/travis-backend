// Stale upload cleanup: pending rows age out, dead results disappear, live
// uploads are never touched. MinIO is unreachable here, so every object call
// exercises the best-effort path.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";

import { appFor } from "../../helpers/app";
import { createTestUser } from "../../helpers/auth";
import {
  closeTestDatabase,
  ensureTestDatabase,
  testDb,
  testOrgId,
  truncateTestDatabase,
} from "../../helpers/db";
import { json } from "../../helpers/json";
import { inspectionRoutes } from "../../../src/features/inspections/routes";
import { sweepStaleUploads, UPLOAD_STALE_MS } from "../../../src/features/results/upload-sweep";
import * as schema from "../../../src/db/schema";

const app = appFor(testDb, inspectionRoutes);

let adminToken = "";
const HOUR = 60 * 60 * 1000;

const authRequest = (path: string, init: RequestInit = {}) =>
  app.request(path, {
    ...init,
    headers: {
      ...((init.headers ?? {}) as Record<string, string>),
      authorization: `Bearer ${adminToken}`,
    },
  });

const GVI_PAYLOAD = {
  kind: "gvi",
  version: 1,
  depthEl: 12.5,
  gviCP: [{ value: 120, remark: "", method: "contact" }],
  condition: "ok",
};

const clip = (overrides: Record<string, unknown> = {}) => ({
  fileName: "clip.mp4",
  contentType: "video/mp4",
  fileSizeBytes: 5 * 1024 * 1024,
  ...overrides,
});

const image = (overrides: Record<string, unknown> = {}) => ({
  fileName: "photo.png",
  contentType: "image/png",
  fileSizeBytes: 1024,
  ...overrides,
});

const seedWorld = async () => {
  await testDb.insert(schema.project).values({ organizationId: testOrgId, displayNumber: 7, projectId: 1, title: "Alpha" });
  await testDb.insert(schema.taskGroup).values({ taskGroupId: 10, projectId: 1, code: "100" });
  await testDb.insert(schema.taskCode).values({ taskCodeId: 20, taskGroupId: 10, code: "101" });
  await testDb.insert(schema.description).values({ descriptionId: 30, taskCodeId: 20, label: "Row A" });
  await testDb.insert(schema.type).values({ typeId: 50, descriptionId: 30, code: "VDM" });
};

const createUploaded = async (body: Record<string, unknown>) => {
  const res = await authRequest("/api/v1/inspections/upload", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId: 1, target: { kind: "description", id: 30 }, inspectionTypeCode: "GVI", payload: GVI_PAYLOAD, ...body }),
  });
  expect(res.status).toBe(201);
  const data = (await json(res)).data as Record<string, any>;
  return { resultId: data.resultId as number, clipId: data.clips?.[0]?.clipId as number | undefined };
};

// age every row the sweep looks at, without waiting an hour
const ageRows = async (resultId: number) => {
  const old = new Date(Date.now() - 2 * UPLOAD_STALE_MS);
  await testDb.update(schema.result).set({ updatedAt: old }).where(eq(schema.result.resultId, resultId));
  await testDb.update(schema.videoClip).set({ lastUpdatedAt: old }).where(eq(schema.videoClip.resultId, resultId));
  await testDb.update(schema.resultImage).set({ lastUpdatedAt: old }).where(eq(schema.resultImage.resultId, resultId));
};

describe("upload sweep", () => {
  beforeAll(async () => {
    await ensureTestDatabase();
  });
  beforeEach(async () => {
    await truncateTestDatabase();
    adminToken = (await createTestUser({ preset: "Admin" })).token;
  });
  afterAll(async () => {
    await closeTestDatabase();
  });

  it("marks stale pending rows and leaves fresh ones alone", async () => {
    await seedWorld();
    const stale = await createUploaded({ clips: [clip()], images: [image()] });
    const fresh = await createUploaded({ clips: [clip()], images: [image()] });
    // age only the first result's assets; its result row stays recent
    await testDb.update(schema.videoClip).set({ lastUpdatedAt: new Date(Date.now() - 2 * HOUR) }).where(eq(schema.videoClip.resultId, stale.resultId));
    await testDb.update(schema.resultImage).set({ lastUpdatedAt: new Date(Date.now() - 2 * HOUR) }).where(eq(schema.resultImage.resultId, stale.resultId));

    const counts = await sweepStaleUploads(new Date(), testDb);

    expect(counts).toEqual({ clips: 1, images: 1, results: 0 });
    const staleClips = await testDb.select().from(schema.videoClip).where(eq(schema.videoClip.resultId, stale.resultId));
    expect(staleClips[0]!.uploadStatus).toBe("failed");
    const staleImages = await testDb.select().from(schema.resultImage).where(eq(schema.resultImage.resultId, stale.resultId));
    expect(staleImages[0]!.status).toBe("rejected");
    const freshClips = await testDb.select().from(schema.videoClip).where(eq(schema.videoClip.resultId, fresh.resultId));
    expect(freshClips[0]!.uploadStatus).toBe("pending");
  });

  it("removes an all-failed result after the grace hour", async () => {
    await seedWorld();
    const { resultId } = await createUploaded({ clips: [clip()], images: [image()] });
    await ageRows(resultId);
    const counts = await sweepStaleUploads(new Date(), testDb);

    expect(counts).toEqual({ clips: 1, images: 1, results: 1 });
    const rows = await testDb.select().from(schema.result).where(eq(schema.result.resultId, resultId));
    expect(rows).toHaveLength(0);
  });

  it("keeps a result while any asset is still ready", async () => {
    await seedWorld();
    const { resultId, clipId } = await createUploaded({ clips: [clip()], images: [] });
    await testDb.update(schema.videoClip).set({ uploadStatus: "ready" }).where(eq(schema.videoClip.clipId, clipId!));
    await ageRows(resultId);

    const counts = await sweepStaleUploads(new Date(), testDb);

    expect(counts).toEqual({ clips: 0, images: 0, results: 0 });
    const rows = await testDb.select().from(schema.result).where(eq(schema.result.resultId, resultId));
    expect(rows).toHaveLength(1);
  });
});


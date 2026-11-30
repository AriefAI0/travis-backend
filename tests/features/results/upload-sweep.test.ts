// Stale upload cleanup. Drafts own their children for a full idle day;
// submitted sessionless results age out in an hour. MinIO is unreachable
// here, so every object call exercises the best-effort path.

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
import { resultRoutes } from "../../../src/features/results/routes";
import {
  sweepStaleUploads,
  DRAFT_STALE_MS,
  UPLOAD_STALE_MS,
} from "../../../src/features/results/upload-sweep";
import * as schema from "../../../src/db/schema";

const app = appFor(testDb, inspectionRoutes, resultRoutes);

let adminToken = "";
const HOUR = 60 * 60 * 1000;
const DAY = DRAFT_STALE_MS;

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

const clip = () => ({
  fileName: "clip.mp4",
  contentType: "video/mp4",
  fileSizeBytes: 5 * 1024 * 1024,
});

const image = () => ({
  fileName: "photo.png",
  contentType: "image/png",
  fileSizeBytes: 1024,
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
    body: JSON.stringify({ projectId: 1, target: { kind: "description", id: 30 }, inspectionTypeCode: "GVI", ...body }),
  });
  expect(res.status).toBe(201);
  const data = (await json(res)).data as Record<string, any>;
  return { resultId: data.resultId as number, clipId: data.clips?.[0]?.clipId as number | undefined };
};

// draft > ready clip > submit: the only path to a sessionless non-draft row
const createSubmitted = async () => {
  const draft = await createUploaded({ clips: [clip()], payload: GVI_PAYLOAD });
  await testDb
    .update(schema.videoClip)
    .set({ uploadStatus: "ready" })
    .where(eq(schema.videoClip.clipId, draft.clipId!));
  const submit = await authRequest(`/api/v1/results/${draft.resultId}/submit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ payload: GVI_PAYLOAD }),
  });
  expect(submit.status).toBe(200);
  return draft;
};

// age every row the sweep looks at, without waiting an hour
const ageRows = async (resultId: number, oldMs: number) => {
  const old = new Date(Date.now() - oldMs);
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

  it("leaves a draft's pending rows alone at the hour", async () => {
    await seedWorld();
    const { resultId } = await createUploaded({ clips: [clip()], images: [image()] });
    await ageRows(resultId, 2 * UPLOAD_STALE_MS);

    const counts = await sweepStaleUploads(new Date(), testDb);

    // the 24h draft rule owns these rows; nothing ages out in an hour
    expect(counts).toEqual({ clips: 0, images: 0, results: 0 });
    const clips = await testDb.select().from(schema.videoClip).where(eq(schema.videoClip.resultId, resultId));
    expect(clips[0]!.uploadStatus).toBe("pending");
    const images = await testDb.select().from(schema.resultImage).where(eq(schema.resultImage.resultId, resultId));
    expect(images[0]!.status).toBe("pending");
  });

  it("purges a draft idle for a day", async () => {
    await seedWorld();
    const { resultId } = await createUploaded({ clips: [clip()], images: [image()] });
    await ageRows(resultId, DAY + HOUR);

    const counts = await sweepStaleUploads(new Date(), testDb);

    expect(counts).toEqual({ clips: 0, images: 0, results: 1 });
    const rows = await testDb.select().from(schema.result).where(eq(schema.result.resultId, resultId));
    expect(rows).toHaveLength(0);
    const clips = await testDb.select().from(schema.videoClip).where(eq(schema.videoClip.resultId, resultId));
    expect(clips).toHaveLength(0);
  });

  it("keeps a draft whose files were touched recently", async () => {
    await seedWorld();
    const { resultId, clipId } = await createUploaded({ clips: [clip()] });
    // result row is two days old, but the clip's part mint is fresh
    await testDb.update(schema.result).set({ updatedAt: new Date(Date.now() - 2 * DAY) }).where(eq(schema.result.resultId, resultId));
    await testDb.update(schema.videoClip).set({ lastUpdatedAt: new Date() }).where(eq(schema.videoClip.clipId, clipId!));

    const counts = await sweepStaleUploads(new Date(), testDb);

    expect(counts).toEqual({ clips: 0, images: 0, results: 0 });
    const rows = await testDb.select().from(schema.result).where(eq(schema.result.resultId, resultId));
    expect(rows).toHaveLength(1);
  });

  it("marks stale pending rows on a submitted result", async () => {
    await seedWorld();
    const { resultId, clipId } = await createSubmitted();
    // a regression: a submitted row back to pending
    // (result row stays fresh so the all-failed pass does not take it too)
    await testDb.update(schema.videoClip).set({ uploadStatus: "pending", lastUpdatedAt: new Date(Date.now() - 2 * UPLOAD_STALE_MS) }).where(eq(schema.videoClip.clipId, clipId!));

    const counts = await sweepStaleUploads(new Date(), testDb);

    expect(counts).toEqual({ clips: 1, images: 0, results: 0 });
    const clips = await testDb.select().from(schema.videoClip).where(eq(schema.videoClip.resultId, resultId));
    expect(clips[0]!.uploadStatus).toBe("failed");
  });

  it("removes an all-failed submitted result after the grace hour", async () => {
    await seedWorld();
    const { resultId, clipId } = await createSubmitted();
    await testDb.update(schema.videoClip).set({ uploadStatus: "failed" }).where(eq(schema.videoClip.clipId, clipId!));
    await ageRows(resultId, 2 * UPLOAD_STALE_MS);

    const counts = await sweepStaleUploads(new Date(), testDb);

    expect(counts).toEqual({ clips: 0, images: 0, results: 1 });
    const rows = await testDb.select().from(schema.result).where(eq(schema.result.resultId, resultId));
    expect(rows).toHaveLength(0);
  });

  it("keeps a submitted result while an asset is still ready", async () => {
    await seedWorld();
    const { resultId } = await createSubmitted();
    await ageRows(resultId, 2 * UPLOAD_STALE_MS);

    const counts = await sweepStaleUploads(new Date(), testDb);

    expect(counts).toEqual({ clips: 0, images: 0, results: 0 });
    const rows = await testDb.select().from(schema.result).where(eq(schema.result.resultId, resultId));
    expect(rows).toHaveLength(1);
  });
});

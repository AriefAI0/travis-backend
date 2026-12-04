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
import { recordingRoutes } from "../../../src/features/recording/routes";
import { resultRoutes } from "../../../src/features/results/routes";
import * as schema from "../../../src/db/schema";

const app = appFor(testDb, inspectionRoutes, recordingRoutes, resultRoutes);

let adminToken = "";
let operatorToken = "";

const authRequest = (path: string, init: RequestInit = {}, token = adminToken) =>
  app.request(path, {
    ...init,
    headers: {
      ...((init.headers ?? {}) as Record<string, string>),
      authorization: `Bearer ${token}`,
    },
  });

const createUploaded = (body: Record<string, unknown>, token = adminToken) =>
  authRequest(
    "/api/v1/inspections/upload",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: 1, ...body }),
    },
    token,
  );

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

// project > task group > task code > description (plus a part-code branch)
const seedWorld = async () => {
  await testDb.insert(schema.project).values({ organizationId: testOrgId, displayNumber: 7, projectId: 1, title: "Alpha" });
  await testDb.insert(schema.taskGroup).values({ taskGroupId: 10, projectId: 1, code: "100" });
  await testDb.insert(schema.taskCode).values({ taskCodeId: 20, taskGroupId: 10, code: "101" });
  await testDb.insert(schema.description).values({ descriptionId: 30, taskCodeId: 20, label: "Row A" });
  await testDb.insert(schema.type).values({ typeId: 50, descriptionId: 30, code: "VDM" });
  await testDb.insert(schema.partCode).values({ partCodeId: 60, typeId: 50, code: "101-105" });

  await testDb.insert(schema.project).values({ organizationId: testOrgId, displayNumber: 8, projectId: 2, title: "Beta" });
  await testDb.insert(schema.taskGroup).values({ taskGroupId: 11, projectId: 2, code: "200" });
  await testDb.insert(schema.taskCode).values({ taskCodeId: 21, taskGroupId: 11, code: "201" });
  await testDb.insert(schema.description).values({ descriptionId: 32, taskCodeId: 21, label: "Row B" });
};

describe("uploaded result create", () => {
  beforeAll(ensureTestDatabase);
  afterAll(closeTestDatabase);
  beforeEach(async () => {
    await truncateTestDatabase();
    adminToken = (await createTestUser({ preset: "Admin" })).token;
    operatorToken = (await createTestUser({ preset: "Operator" })).token;
  });

  it("creates a draft result with pending clip and image rows", async () => {
    await seedWorld();

    const res = await createUploaded({
      target: { kind: "description", id: 30 },
      inspectionTypeCode: "GVI",
      resultClass: "normal",
      payload: GVI_PAYLOAD,
      clips: [clip()],
      images: [image()],
    });

    expect(res.status).toBe(201);
    const body = (await json(res)).data as Record<string, any>;
    const resultId = body.resultId as number;
    expect(resultId).toBeNumber();

    const ticket = body.clips[0];
    expect(ticket.mode).toBe("single");
    expect(ticket.clipId).toBeNumber();
    expect(typeof ticket.url).toBe("string");
    expect(body.images[0].imageId).toBeNumber();

    const rows = await testDb.select().from(schema.result).where(eq(schema.result.resultId, resultId));
    const resultRow = rows[0]!;
    expect(resultRow.sessionId).toBeNull();
    expect(resultRow.isRa).toBe(false);
    expect(resultRow.isDraft).toBe(true);
    expect(resultRow.layer).toBeNull();
    expect(resultRow.descriptionId).toBe(30);
    // drafts sit outside the session numbering until submit
    expect(resultRow.displayNumber).toBeNull();
    expect(resultRow.masterEndMs).not.toBeNull();
    expect(resultRow.masterStartMs).toBe(resultRow.masterEndMs);
    expect(resultRow.inspectionFormId).not.toBeNull();

    const clips = await testDb.select().from(schema.videoClip).where(eq(schema.videoClip.clipId, ticket.clipId));
    const clipRow = clips[0]!;
    expect(clipRow.sourceKind).toBe("uploaded");
    expect(clipRow.uploadStatus).toBe("pending");
    expect(clipRow.sessionId).toBeNull();
    expect(clipRow.storageStem).toContain(`/upload-${resultId}`);
    expect(clipRow.originalFileName).toBe("clip.mp4");

    const images = await testDb.select().from(schema.resultImage).where(eq(schema.resultImage.imageId, body.images[0].imageId));
    expect(images[0]!.status).toBe("pending");
  });

  it("creates a draft without files, deferring them to the add-clip route", async () => {
    await seedWorld();

    const res = await createUploaded({
      target: { kind: "description", id: 30 },
      inspectionTypeCode: "GVI",
      payload: GVI_PAYLOAD,
    });

    expect(res.status).toBe(201);
    const body = (await json(res)).data as Record<string, any>;
    expect(body.clips).toEqual([]);
    expect(body.images).toEqual([]);
  });

  it("requires an administrator", async () => {
    await seedWorld();

    const res = await createUploaded(
      {
        target: { kind: "description", id: 30 },
        inspectionTypeCode: "GVI",
        payload: GVI_PAYLOAD,
        clips: [clip()],
      },
      operatorToken,
    );

    expect(res.status).toBe(403);
  });

  it("rejects a target from another project", async () => {
    await seedWorld();

    const res = await createUploaded({
      target: { kind: "description", id: 32 },
      inspectionTypeCode: "GVI",
      payload: GVI_PAYLOAD,
      clips: [clip()],
    });

    expect(res.status).toBe(400);
  });

  it("rejects an image over the admin cap", async () => {
    await seedWorld();

    const res = await createUploaded({
      target: { kind: "description", id: 30 },
      inspectionTypeCode: "GVI",
      payload: GVI_PAYLOAD,
      images: [image({ fileSizeBytes: 21 * 1024 * 1024 })],
    });

    expect(res.status).toBe(413);
  });

  it("rejects an unsupported clip content type", async () => {
    await seedWorld();

    const res = await createUploaded({
      target: { kind: "description", id: 30 },
      inspectionTypeCode: "GVI",
      payload: GVI_PAYLOAD,
      clips: [clip({ contentType: "video/x-msvideo", fileName: "a.avi" })],
    });

    expect(res.status).toBe(400);
  });

  it("keeps submitted rows in their own sidebar bucket, drafts invisible", async () => {
    await seedWorld();

    await createUploaded({
      target: { kind: "description", id: 30 },
      inspectionTypeCode: "GVI",
      payload: GVI_PAYLOAD,
      clips: [clip()],
    });
    // the draft itself: invisible
    let sessions = ((await json(await authRequest("/api/v1/descriptions/30/results"))).data as any)
      .sessions as Array<Record<string, any>>;
    expect(sessions).toHaveLength(0);

    // same result submitted: visible in the sessionless bucket
    await testDb.insert(schema.session).values({ displayNumber: 1, sessionId: 101, projectId: 1, name: "Run 1", startEpoch: 1000 });
    await testDb.insert(schema.result).values({
      displayNumber: 5001,
      inspectionTypeCode: "GVI",
      descriptionId: 30,
      layer: 1,
      masterStartMs: 0,
      masterEndMs: 10,
      projectId: 1,
      sessionId: 101,
    });
    const draftRows = await testDb.select().from(schema.result).where(eq(schema.result.isDraft, true));
    const draftId = draftRows[0]!.resultId;
    await testDb
      .update(schema.videoClip)
      .set({ uploadStatus: "ready" })
      .where(eq(schema.videoClip.resultId, draftId));
    const submit = await authRequest(`/api/v1/results/${draftId}/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ payload: GVI_PAYLOAD }),
    });
    expect(submit.status).toBe(200);

    sessions = ((await json(await authRequest("/api/v1/descriptions/30/results"))).data as any)
      .sessions as Array<Record<string, any>>;
    expect(sessions).toHaveLength(2);
    expect(sessions[0]!.source).toBe("live");
    expect(sessions[0]!.sessionId).toBe(101);
    expect(sessions[1]!.source).toBe("uploaded");
    expect(sessions[1]!.sessionId).toBeNull();
    expect(sessions[1]!.results).toHaveLength(1);
  });

  describe("finalize guards", () => {
    // fresh uploaded draft plus the clip id the create route handed back
    const uploaded = async () => {
      await seedWorld();
      const res = await createUploaded({
        target: { kind: "description", id: 30 },
        inspectionTypeCode: "GVI",
        payload: GVI_PAYLOAD,
        clips: [clip()],
      });
      expect(res.status).toBe(201);
      const data = (await json(res)).data as Record<string, any>;
      return { resultId: data.resultId as number, clipId: data.clips[0].clipId as number };
    };

    it("answers 404 for an unknown clip", async () => {
      const res = await authRequest("/api/v1/clips/9999/finalize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(404);
    });

    it("refuses to finalize a live clip", async () => {
      const { resultId } = await uploaded();
      await testDb.insert(schema.session).values({ displayNumber: 1, sessionId: 101, projectId: 1, name: "Run 1", startEpoch: 1000 });
      const [liveClip] = await testDb
        .insert(schema.videoClip)
        .values({ resultId, sessionId: 101, startOffsetMs: 0 })
        .returning({ clipId: schema.videoClip.clipId });

      const res = await authRequest(`/api/v1/clips/${liveClip!.clipId}/finalize`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe("wrong_state");
    });

    it("refuses part minting on a single-PUT clip", async () => {
      const { clipId } = await uploaded();

      const res = await authRequest(`/api/v1/clips/${clipId}/multipart/parts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ partNumbers: [1] }),
      });
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe("wrong_state");
    });

    it("blocks an operator from finalizing", async () => {
      const { clipId } = await uploaded();

      const res = await authRequest(`/api/v1/clips/${clipId}/finalize`, { method: "POST" }, operatorToken);
      expect(res.status).toBe(403);
    });
  });

  describe("play-url and playback read", () => {
    const uploaded = async () => {
      await seedWorld();
      const res = await createUploaded({
        target: { kind: "description", id: 30 },
        inspectionTypeCode: "GVI",
        payload: GVI_PAYLOAD,
        clips: [clip()],
      });
      expect(res.status).toBe(201);
      const data = (await json(res)).data as Record<string, any>;
      return { resultId: data.resultId as number, clipId: data.clips[0].clipId as number };
    };

    it("refuses a pending clip", async () => {
      const { clipId } = await uploaded();

      const res = await authRequest(`/api/v1/clips/${clipId}/play-url`);
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe("clip_not_ready");
    });

    it("serves a 24h url with the original name once ready", async () => {
      const { clipId } = await uploaded();
      await testDb
        .update(schema.videoClip)
        .set({ uploadStatus: "ready", endOffsetMs: 4200, browserPlayable: true })
        .where(eq(schema.videoClip.clipId, clipId));

      const res = await authRequest(`/api/v1/clips/${clipId}/play-url`);
      expect(res.status).toBe(200);
      const data = (await json(res)).data as Record<string, any>;
      expect(data.url).toContain(`/clip-${clipId}.mp4`);
      expect(data.durationMs).toBe(4200);
      expect(data.contentType).toBe("video/mp4");
      expect(data.playback).toBe("native");
      expect(data.browserPlayable).toBe(true);
      expect(data.originalFileName).toBe("clip.mp4");
    });

    it("serves a save link with the original name and size", async () => {
      const { clipId } = await uploaded();
      await testDb
        .update(schema.videoClip)
        .set({ uploadStatus: "ready", endOffsetMs: 4200, browserPlayable: false })
        .where(eq(schema.videoClip.clipId, clipId));

      const res = await authRequest(`/api/v1/clips/${clipId}/download`);
      expect(res.status).toBe(200);
      const data = (await json(res)).data as Record<string, any>;
      expect(data.url).toContain(`/clip-${clipId}.mp4`);
      expect(data.url).toContain("response-content-disposition");
      expect(data.fileName).toBe("clip.mp4");
      expect(data.contentType).toBe("video/mp4");
    });

    it("marks an unprobed clip as not browser playable", async () => {
      const { clipId } = await uploaded();
      await testDb
        .update(schema.videoClip)
        .set({ uploadStatus: "ready" })
        .where(eq(schema.videoClip.clipId, clipId));

      const res = await authRequest(`/api/v1/clips/${clipId}/play-url`);
      expect(res.status).toBe(200);
      const data = (await json(res)).data as Record<string, any>;
      expect(data.browserPlayable).toBe(false);
    });

    it("includes an uploaded clip in the batch playback read", async () => {
      const { resultId, clipId } = await uploaded();

      const res = await authRequest("/api/v1/clips/by-result-ids", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ resultIds: [resultId] }),
      });
      expect(res.status).toBe(200);
      const data = (await json(res)).data as Record<string, any>;
      expect(data[String(resultId)][0].clipId).toBe(clipId);
      expect(data[String(resultId)][0].sessionId).toBeNull();
    });

    it("reads evidence as empty while the draft is open", async () => {
      const { resultId } = await uploaded();

      const res = await authRequest(`/api/v1/results/${resultId}/evidence`);
      expect(res.status).toBe(200);
      expect((await json(res)).data).toEqual({ clips: [], images: [] });
    });
  });

  describe("draft clip add and remove", () => {
    const uploaded = async () => {
      await seedWorld();
      const res = await createUploaded({
        target: { kind: "description", id: 30 },
        inspectionTypeCode: "GVI",
        payload: GVI_PAYLOAD,
      });
      expect(res.status).toBe(201);
      return ((await json(res)).data as Record<string, any>).resultId as number;
    };

    it("adds a clip with a fresh single-PUT ticket", async () => {
      const resultId = await uploaded();

      const res = await authRequest(`/api/v1/results/${resultId}/clips`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(clip({ fileName: "take-2.mp4" })),
      });
      expect(res.status).toBe(201);
      const ticket = (await json(res)).data as Record<string, any>;
      expect(ticket.mode).toBe("single");
      expect(ticket.fileName).toBe("take-2.mp4");
      expect(ticket.url).toContain(`/clip-${ticket.clipId}.mp4`);

      const rows = await testDb.select().from(schema.videoClip).where(eq(schema.videoClip.clipId, ticket.clipId));
      expect(rows[0]!.originalFileName).toBe("take-2.mp4");
      expect(rows[0]!.uploadStatus).toBe("pending");
    });

    it("refuses an unsupported clip content type", async () => {
      const resultId = await uploaded();

      const res = await authRequest(`/api/v1/results/${resultId}/clips`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(clip({ contentType: "video/x-msvideo", fileName: "a.avi" })),
      });
      expect(res.status).toBe(400);
    });

    it("refuses a clip on a submitted result", async () => {
      const resultId = await uploaded();
      await authRequest(`/api/v1/results/${resultId}/clips`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(clip()),
      });
      const rows = await testDb.select().from(schema.videoClip).where(eq(schema.videoClip.resultId, resultId));
      await testDb
        .update(schema.videoClip)
        .set({ uploadStatus: "ready" })
        .where(eq(schema.videoClip.clipId, rows[0]!.clipId));
      const submit = await authRequest(`/api/v1/results/${resultId}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ payload: GVI_PAYLOAD }),
      });
      expect(submit.status).toBe(200);

      const res = await authRequest(`/api/v1/results/${resultId}/clips`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(clip()),
      });
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe("not_a_draft");
    });

    it("removes a clip and its row", async () => {
      const resultId = await uploaded();
      const add = await authRequest(`/api/v1/results/${resultId}/clips`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(clip()),
      });
      const clipId = ((await json(add)).data as Record<string, any>).clipId as number;

      const res = await authRequest(`/api/v1/clips/${clipId}`, { method: "DELETE" });
      expect(res.status).toBe(200);
      const rows = await testDb.select().from(schema.videoClip).where(eq(schema.videoClip.clipId, clipId));
      expect(rows).toHaveLength(0);
    });

    it("blocks an operator", async () => {
      const resultId = await uploaded();

      const res = await authRequest(
        `/api/v1/results/${resultId}/clips`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(clip()),
        },
        operatorToken,
      );
      expect(res.status).toBe(403);
    });
  });

  describe("submit", () => {
    const uploaded = async () => {
      await seedWorld();
      const res = await createUploaded({
        target: { kind: "description", id: 30 },
        inspectionTypeCode: "GVI",
        payload: GVI_PAYLOAD,
        clips: [clip()],
        images: [image()],
      });
      expect(res.status).toBe(201);
      const data = (await json(res)).data as Record<string, any>;
      return {
        resultId: data.resultId as number,
        clipId: data.clips[0].clipId as number,
        imageId: data.images[0].imageId as number,
      };
    };

    const submitBody = JSON.stringify({
      payload: GVI_PAYLOAD,
      remarks: "  checked from desk  ",
    });

    it("flips the draft visible and writes the typed detail", async () => {
      const { resultId, clipId, imageId } = await uploaded();
      await testDb.update(schema.videoClip).set({ uploadStatus: "ready", endOffsetMs: 4200 }).where(eq(schema.videoClip.clipId, clipId));
      await testDb.update(schema.resultImage).set({ status: "ready" }).where(eq(schema.resultImage.imageId, imageId));

      const res = await authRequest(`/api/v1/results/${resultId}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: submitBody,
      });
      expect(res.status).toBe(200);

      const rows = await testDb.select().from(schema.result).where(eq(schema.result.resultId, resultId));
      expect(rows[0]!.isDraft).toBe(false);
      expect(rows[0]!.remarks).toBe("checked from desk");
      const details = await testDb.select().from(schema.resultGvi).where(eq(schema.resultGvi.resultId, resultId));
      expect(details).toHaveLength(1);
    });

    it("refuses a second submit", async () => {
      const { resultId, clipId, imageId } = await uploaded();
      await testDb.update(schema.videoClip).set({ uploadStatus: "ready" }).where(eq(schema.videoClip.clipId, clipId));
      await testDb.update(schema.resultImage).set({ status: "ready" }).where(eq(schema.resultImage.imageId, imageId));
      await authRequest(`/api/v1/results/${resultId}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: submitBody,
      });

      const res = await authRequest(`/api/v1/results/${resultId}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: submitBody,
      });
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe("not_a_draft");
    });

    it("refuses while a clip is still pending", async () => {
      const { resultId } = await uploaded();

      const res = await authRequest(`/api/v1/results/${resultId}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: submitBody,
      });
      expect(res.status).toBe(400);
      expect((await json(res)).code).toBe("files_not_ready");
    });

    it("refuses a draft with no files", async () => {
      await seedWorld();
      const res = await createUploaded({
        target: { kind: "description", id: 30 },
        inspectionTypeCode: "GVI",
        payload: GVI_PAYLOAD,
      });
      const resultId = ((await json(res)).data as Record<string, any>).resultId as number;

      const submit = await authRequest(`/api/v1/results/${resultId}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: submitBody,
      });
      expect(submit.status).toBe(400);
      expect((await json(submit)).code).toBe("no_files");
    });

    it("refuses a payload that fails validation", async () => {
      const { resultId, clipId, imageId } = await uploaded();
      await testDb.update(schema.videoClip).set({ uploadStatus: "ready" }).where(eq(schema.videoClip.clipId, clipId));
      await testDb.update(schema.resultImage).set({ status: "ready" }).where(eq(schema.resultImage.imageId, imageId));

      const res = await authRequest(`/api/v1/results/${resultId}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ payload: { kind: "cvi", version: 1 } }),
      });
      expect(res.status).toBe(400);
      expect((await json(res)).code).toBe("payload_invalid");
    });
  });

  describe("discard", () => {
    it("drops the draft and every row under it", async () => {
      await seedWorld();
      const res = await createUploaded({
        target: { kind: "description", id: 30 },
        inspectionTypeCode: "GVI",
        payload: GVI_PAYLOAD,
        clips: [clip()],
        images: [image()],
      });
      const data = (await json(res)).data as Record<string, any>;
      const resultId = data.resultId as number;

      const discard = await authRequest(`/api/v1/results/${resultId}`, { method: "DELETE" });
      expect(discard.status).toBe(200);
      const rows = await testDb.select().from(schema.result).where(eq(schema.result.resultId, resultId));
      expect(rows).toHaveLength(0);
      const clips = await testDb.select().from(schema.videoClip).where(eq(schema.videoClip.resultId, resultId));
      expect(clips).toHaveLength(0);
    });

    it("refuses a submitted result", async () => {
      await seedWorld();
      const res = await createUploaded({
        target: { kind: "description", id: 30 },
        inspectionTypeCode: "GVI",
        payload: GVI_PAYLOAD,
        clips: [clip()],
      });
      const data = (await json(res)).data as Record<string, any>;
      const resultId = data.resultId as number;
      const clipId = data.clips[0].clipId as number;
      await testDb.update(schema.videoClip).set({ uploadStatus: "ready" }).where(eq(schema.videoClip.clipId, clipId));
      await authRequest(`/api/v1/results/${resultId}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ payload: GVI_PAYLOAD }),
      });

      const discard = await authRequest(`/api/v1/results/${resultId}`, { method: "DELETE" });
      expect(discard.status).toBe(409);
      expect((await json(discard)).code).toBe("not_a_draft");
    });
  });

  describe("upload-state", () => {
    const uploaded = async (body: Record<string, unknown> = { clips: [clip()], images: [image()] }) => {
      await seedWorld();
      const res = await createUploaded({
        target: { kind: "description", id: 30 },
        inspectionTypeCode: "GVI",
        payload: GVI_PAYLOAD,
        ...body,
      });
      expect(res.status).toBe(201);
      const data = (await json(res)).data as Record<string, any>;
      return {
        resultId: data.resultId as number,
        clipId: data.clips[0]?.clipId as number | undefined,
        imageId: data.images[0]?.imageId as number | undefined,
      };
    };

    it("lists pending rows with a fresh ticket for each", async () => {
      const { resultId, clipId, imageId } = await uploaded();

      const res = await authRequest(`/api/v1/results/${resultId}/upload-state`);
      expect(res.status).toBe(200);
      const data = (await json(res)).data as Record<string, any>;

      expect(data.isDraft).toBe(true);
      expect(data.clips).toEqual([
        {
          clipId,
          fileName: "clip.mp4",
          uploadStatus: "pending",
          thumbnailStatus: "pending",
          thumbnailUrl: null,
        },
      ]);
      expect(data.images).toEqual([
        { imageId, fileName: expect.any(String), status: "pending" },
      ]);
      expect(data.tickets).toHaveLength(2);
      const clipTicket = data.tickets.find((row: any) => row.kind === "clip");
      expect(clipTicket.url).toContain(`/clip-${clipId}.mp4`);
      expect(clipTicket.uploadId).toBeUndefined();
      const imageTicket = data.tickets.find((row: any) => row.kind === "image");
      expect(imageTicket.imageId).toBe(imageId);
      expect(imageTicket.url).toBeString();
    });

    it("mints missing part urls for a multipart clip", async () => {
      const { resultId, clipId } = await uploaded({ clips: [clip()] });
      await testDb
        .update(schema.videoClip)
        .set({ multipartUploadId: "upload-1", fileSizeBytes: 70 * 1024 * 1024 })
        .where(eq(schema.videoClip.clipId, clipId!));

      const res = await authRequest(`/api/v1/results/${resultId}/upload-state`);
      expect(res.status).toBe(200);
      const data = (await json(res)).data as Record<string, any>;

      const ticket = data.tickets[0];
      expect(ticket.uploadId).toBe("upload-1");
      expect(ticket.url).toBeUndefined();
      // 70 MiB at the 16 MiB part floor = five 14 MiB parts
      expect(ticket.parts.map((part: any) => part.partNumber)).toEqual([1, 2, 3, 4, 5]);
      expect(ticket.parts[0].url).toBeString();
    });

    it("keeps ready rows listed with no tickets", async () => {
      const { resultId, clipId, imageId } = await uploaded();
      await testDb
        .update(schema.videoClip)
        .set({ uploadStatus: "ready", thumbnailKey: `upload-${resultId}/clip-${clipId}/thumb.jpg` })
        .where(eq(schema.videoClip.clipId, clipId!));
      await testDb
        .update(schema.resultImage)
        .set({ status: "ready" })
        .where(eq(schema.resultImage.imageId, imageId!));

      const res = await authRequest(`/api/v1/results/${resultId}/upload-state`);
      expect(res.status).toBe(200);
      const data = (await json(res)).data as Record<string, any>;
      expect(data.clips[0].uploadStatus).toBe("ready");
      expect(data.clips[0].thumbnailStatus).toBe("ready");
      expect(data.clips[0].thumbnailUrl).toBeString();
      expect(data.images[0].status).toBe("ready");
      expect(data.tickets).toEqual([]);
    });

    it("refuses an operator", async () => {
      const { resultId } = await uploaded();

      const res = await authRequest(`/api/v1/results/${resultId}/upload-state`, {}, operatorToken);
      expect(res.status).toBe(403);
    });
  });
});

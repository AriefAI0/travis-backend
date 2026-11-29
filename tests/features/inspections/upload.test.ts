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
import * as schema from "../../../src/db/schema";

const app = appFor(testDb, inspectionRoutes, resultRoutes);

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

  it("creates a sessionless result with pending clip and image rows", async () => {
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
    expect(resultRow.layer).toBeNull();
    expect(resultRow.descriptionId).toBe(30);
    expect(resultRow.displayNumber).toBe(1);
    expect(resultRow.masterEndMs).not.toBeNull();
    expect(resultRow.masterStartMs).toBe(resultRow.masterEndMs);
    expect(resultRow.inspectionFormId).not.toBeNull();

    const clips = await testDb.select().from(schema.videoClip).where(eq(schema.videoClip.clipId, ticket.clipId));
    const clipRow = clips[0]!;
    expect(clipRow.sourceKind).toBe("uploaded");
    expect(clipRow.uploadStatus).toBe("pending");
    expect(clipRow.sessionId).toBeNull();
    expect(clipRow.storageStem).toContain(`/upload-${resultId}`);

    const images = await testDb.select().from(schema.resultImage).where(eq(schema.resultImage.imageId, body.images[0].imageId));
    expect(images[0]!.status).toBe("pending");
  });

  it("gives the next upload the next project display number", async () => {
    await seedWorld();

    await createUploaded({
      target: { kind: "description", id: 30 },
      inspectionTypeCode: "GVI",
      payload: GVI_PAYLOAD,
      clips: [clip()],
    });
    const second = await createUploaded({
      target: { kind: "description", id: 30 },
      inspectionTypeCode: "GVI",
      payload: GVI_PAYLOAD,
      clips: [clip()],
    });

    expect(second.status).toBe(201);
    const secondId = ((await json(second)).data as Record<string, any>).resultId as number;
    const rows = await testDb.select().from(schema.result).where(eq(schema.result.resultId, secondId));
    expect(rows[0]!.displayNumber).toBe(2);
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

  it("rejects a manifest with no files", async () => {
    await seedWorld();

    const res = await createUploaded({
      target: { kind: "description", id: 30 },
      inspectionTypeCode: "GVI",
      payload: GVI_PAYLOAD,
    });

    expect(res.status).toBe(400);
  });

  it("keeps uploaded rows in their own sidebar bucket", async () => {
    await seedWorld();

    await createUploaded({
      target: { kind: "description", id: 30 },
      inspectionTypeCode: "GVI",
      payload: GVI_PAYLOAD,
      clips: [clip()],
    });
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

    const res = await authRequest("/api/v1/descriptions/30/results");
    expect(res.status).toBe(200);
    const sessions = ((await json(res)).data as Record<string, any>).sessions as Array<Record<string, any>>;

    expect(sessions).toHaveLength(2);
    expect(sessions[0]!.source).toBe("live");
    expect(sessions[0]!.sessionId).toBe(101);
    expect(sessions[1]!.source).toBe("uploaded");
    expect(sessions[1]!.sessionId).toBeNull();
    expect(sessions[1]!.results).toHaveLength(1);
  });

  describe("finalize guards", () => {
    // fresh uploaded result plus the clip id the create route handed back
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
});

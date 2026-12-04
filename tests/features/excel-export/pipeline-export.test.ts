import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import ExcelJS from "exceljs";
import { writeTypeWorkbook } from "../../../src/features/excel-export/workbook";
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
import { excelExportRoutes } from "../../../src/features/excel-export/routes";
import { pipelineRoutes } from "../../../src/features/pipeline/routes";
import {
  excelWorkerDeps,
  resetExcelWorkerDeps,
  runExcelExport,
} from "../../../src/features/excel-export/worker";
import type { ExcelExportRow } from "../../../src/db/repositories/excel-export.repository";
import { gatherPipelineExport } from "../../../src/features/excel-export/pipeline-export";
import { parsePipelineWorkbook } from "../../../src/features/pipeline/parse-sheet";
import * as schema from "../../../src/db/schema";

// a pipeline export rides the excel surface: one table, its events and clips
const app = appFor(testDb, pipelineRoutes, excelExportRoutes);

let token = "";

beforeAll(ensureTestDatabase);
beforeEach(async () => {
  await truncateTestDatabase();
  const user = await createTestUser({ preset: "Admin" });
  token = user.token;
});
afterAll(closeTestDatabase);

// project > group > code > description, the chain a pipeline target resolves through
const seedTree = async () => {
  await testDb.insert(schema.project).values({
    organizationId: testOrgId,
    projectId: 1,
    displayNumber: 1,
    title: "Alpha",
  });
  await testDb.insert(schema.taskGroup).values({ taskGroupId: 1, projectId: 1, code: "100" });
  await testDb.insert(schema.taskCode).values({ taskCodeId: 10, taskGroupId: 1, code: "101" });
  await testDb.insert(schema.description).values({
    descriptionId: 100,
    taskCodeId: 10,
    label: "Pipeline A",
  });
};

const request = (path: string, init: RequestInit = {}) =>
  Promise.resolve(
    app.request(path, {
      ...init,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        ...(init.headers ?? {}),
      },
    }),
  );

type Body<T> = { data: T };

// a blank table through the real route, so the result row lands as the app makes it
const blankSession = async (): Promise<number> => {
  const res = await request("/api/v1/pipeline/sessions", {
    method: "POST",
    body: JSON.stringify({ descriptionId: 100 }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as Body<{ sessionId: number }>;
  return body.data.sessionId;
};

const preview = (targets: string[], types: string[] = ["PIPELINE"]) =>
  request("/api/v1/projects/1/excel-exports/preview", {
    method: "POST",
    body: JSON.stringify({ targets, types }),
  });

describe("pipeline excel export", () => {
  it("previews one table with its own counts", async () => {
    await seedTree();
    const sessionId = await blankSession();

    const res = await preview([`pipeline:${sessionId}`]);

    expect(res.status).toBe(200);
    const body = (await res.json()) as Body<{
      pipeline: { sessionId: number; sheetName: string; eventCount: number; clipCount: number };
    }>;
    expect(body.data.pipeline.sessionId).toBe(sessionId);
    expect(body.data.pipeline.eventCount).toBe(0);
    expect(body.data.pipeline.clipCount).toBe(0);
  });

  // Every selected session becomes a sheet.
  it("exports all selected tables and rejects cross-project targets", async () => {
    await seedTree();
    const first = await blankSession();
    const second = await blankSession();
    const data = await gatherPipelineExport({ sessionId: first, sessionIds: [first, second], projectId: 1 }, testOrgId, testDb);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await writeTypeWorkbook(data.sheet, { sheets: data.sheets }) as unknown as ArrayBuffer);
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["Table 1", "Table 2"]);
    const body = await (await preview([`pipeline:${first}`, `pipeline:${second}`])).json() as Body<{ pipeline: { tables: unknown[] } }>;
    expect(body.data.pipeline.tables).toHaveLength(2);
    await expect(gatherPipelineExport({ sessionId: first, projectId: 999 }, testOrgId, testDb)).rejects.toThrow();
    const invalid = await preview([`pipeline:${first}`, "description:100"]);
    expect(invalid.status).toBe(400);
  });

  it("queues an export for the table", async () => {
    await seedTree();
    const sessionId = await blankSession();

    const res = await request("/api/v1/projects/1/excel-exports", {
      method: "POST",
      body: JSON.stringify({ targets: [`pipeline:${sessionId}`], types: ["PIPELINE"], media: "raw" }),
    });

    expect(res.status).toBe(202);
    const body = (await res.json()) as Body<{ id: string; status: string; media: string }>;
    expect(body.data.status).toBe("queued");
    expect(body.data.media).toBe("raw");
  });

  it("rejects a table from another organization", async () => {
    await seedTree();
    const sessionId = await blankSession();

    // the caller's org no longer owns the project behind the table
    await testDb.insert(schema.organization).values({ name: "outsider" }).onConflictDoNothing();
    const [other] = await testDb
      .select()
      .from(schema.organization)
      .where(eq(schema.organization.name, "outsider"));
    await testDb.update(schema.project).set({ organizationId: other!.organizationId });

    const res = await preview([`pipeline:${sessionId}`]);

    expect(res.status).toBe(404);
  });
});

// the row the worker claims, shaped like a queued pipeline export
const exportRow = (targets: string[], media: "raw" | "clips"): ExcelExportRow => ({
  id: "00000000-0000-0000-0000-000000000009",
  organizationId: testOrgId,
  projectId: 1,
  ownerUserId: "user-1",
  types: ["PIPELINE"],
  targets,
  media,
  name: "",
  lane: "light",
  status: "running",
  phase: "",
  itemsTotal: 1,
  itemsDone: 0,
  bytesWritten: 0,
  attempts: 1,
  errors: [],
  packageKey: null,
  packageSize: null,
  requestHash: "hash",
  expiresAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
});

describe("pipeline export worker", () => {
  let row: ExcelExportRow;
  let stored: Map<string, Buffer>;
  let packaged: string[];
  let sheets: { sheet: string; rows: number }[];

  beforeEach(() => {
    resetExcelWorkerDeps();
    row = exportRow([], "raw");
    stored = new Map();
    packaged = [];
    sheets = [];
    excelWorkerDeps.read = async () => row;
    excelWorkerDeps.gatherPipeline = (scope, organizationId) =>
      gatherPipelineExport(scope, organizationId, testDb);
    excelWorkerDeps.build = async (sheet) => {
      sheets.push({ sheet: sheet.sheet, rows: sheet.rows.length });
      return Buffer.from("workbook");
    };
    excelWorkerDeps.package = async (key, entries) => {
      packaged = entries.map((entry) => entry.name);
      return { bytes: 42, key };
    };
    excelWorkerDeps.putObject = async (key, body) => void stored.set(key, body);
    excelWorkerDeps.removeObject = async (key) => void stored.delete(key);
    excelWorkerDeps.emit = () => {};
    excelWorkerDeps.move = async (id, from, patch) => {
      if (row.id !== id || row.status !== from) return false;
      row = { ...row, ...patch } as ExcelExportRow;
      return true;
    };
  });

  afterAll(() => resetExcelWorkerDeps());

  // Worker exports every table without colliding video names.
  it("packages multiple tables with separate clip paths", async () => {
    await seedTree();
    const ids = [await blankSession(), await blankSession()];
    for (const [index, sessionId] of ids.entries()) {
      await request(`/api/v1/pipeline/sessions/${sessionId}/events`, {
        method: "POST",
        body: JSON.stringify({ eventType: `Reading ${index + 1}`, kp: index, startTime: "20:36:17", videoTimestampSec: 90000, remarks: "note" }),
      });
      await testDb.insert(schema.pipelineClip).values({
        sessionId, sequence: 1, originalFileName: "shift.mp4", storageStem: "stem",
        contentType: "video/mp4", uploadStatus: "ready", fileSizeBytes: 10,
      });
    }
    excelWorkerDeps.build = writeTypeWorkbook;
    row = exportRow(ids.map((id) => `pipeline:${id}`), "raw");
    await runExcelExport(row);
    expect(row.status).toBe("ready");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(stored.get(row.packageKey!)! as unknown as ArrayBuffer);
    expect(workbook.worksheets).toHaveLength(2);
    const first = workbook.worksheets[0]!;
    expect(first.getRow(1).values).toEqual([undefined, "start_time", "event", "comment", "kp_km", "easting_m", "northing_m", "video_timestamp", "remarks"]);
    expect((first.getCell("A2").value as Date).toISOString()).toBe("1899-12-30T20:36:17.000Z");
    expect(first.getCell("A2").numFmt).toBe("hh:mm:ss");
    expect((first.getCell("G2").value as Date).toISOString()).toBe("1899-12-31T01:00:00.000Z");
    expect(first.getCell("G2").numFmt).toBe("[h]:mm:ss");
    expect(first.getCell("H2").value).toBe("note");
    const roundTrip = new ExcelJS.Workbook();
    await roundTrip.xlsx.load(stored.get(row.packageKey!)! as unknown as ArrayBuffer);
    roundTrip.removeWorksheet(roundTrip.worksheets[1]!.id);
    const parsed = await parsePipelineWorkbook(Buffer.from(await roundTrip.xlsx.writeBuffer()));
    expect(parsed[0]!.events[0]).toMatchObject({ startTime: "20:36:17", eventType: "Reading 1", videoTimestampSec: 90000, remarks: "note", kp: "0.000" });
    expect(workbook.worksheets[0]!.getCell("B2").value).toBe("Reading 1");
    expect(workbook.worksheets[1]!.getCell("B2").value).toBe("Reading 2");
    row = exportRow(ids.map((id) => `pipeline:${id}`), "clips");
    await runExcelExport(row);
    expect(row.status).toBe("ready");
    const videos = packaged.filter((name) => name.endsWith("shift.mp4"));
    expect(videos).toHaveLength(2);
    expect(new Set(videos).size).toBe(2);
  });

  it("ships the table as one workbook and its clips in the zip", async () => {
    await seedTree();
    const sessionId = await blankSession();
    await request(`/api/v1/pipeline/sessions/${sessionId}/events`, {
      method: "POST",
      body: JSON.stringify({ eventType: "CP MEASUREMENT", kp: 1.25, comment: "reading" }),
    });
    await testDb.insert(schema.pipelineClip).values({
      sessionId,
      sequence: 1,
      originalFileName: "shift-1.mp4",
      storageStem: "stem",
      contentType: "video/mp4",
      uploadStatus: "ready",
      fileSizeBytes: 10,
      durationMs: 1_000,
    });
    const targets = [`pipeline:${sessionId}`];

    // raw: one xlsx, no archive
    row = exportRow(targets, "raw");
    await runExcelExport(row);

    expect(row.status).toBe("ready");
    expect(sheets).toEqual([{ sheet: expect.any(String), rows: 1 }]);
    expect(packaged).toEqual([]);
    expect(stored.get(row.packageKey!)?.toString()).toBe("workbook");

    // clips: the workbook plus the video folder
    row = exportRow(targets, "clips");
    await runExcelExport(row);

    expect(row.status).toBe("ready");
    expect(packaged.some((name) => name.endsWith("/videos/shift-1.mp4"))).toBe(true);
    expect(packaged.some((name) => /PIPELINE_\d{4}-\d{2}-\d{2}_[^/]*\.xlsx$/.test(name))).toBe(true);
  });
});

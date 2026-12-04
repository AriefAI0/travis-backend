import ExcelJS from "exceljs";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, afterAll, describe, expect, it } from "bun:test";
import { appFor } from "../../helpers/app";
import { bearer, createTestUser } from "../../helpers/auth";
import {
  closeTestDatabase,
  ensureTestDatabase,
  testDb,
  testOrgId,
  truncateTestDatabase,
} from "../../helpers/db";
import { json } from "../../helpers/json";
import { pipelineRoutes } from "../../../src/features/pipeline/routes";
import * as schema from "../../../src/db/schema";

const app = appFor(testDb, pipelineRoutes);

const DESCRIPTION_ID = 100;
const HEADER = ["Start Time", "Event", "Comment", "KP", "Easting", "Northing", "Video TS", "TS A", "TS B", "Task Code", "CP mV"];

let token = "";

// one project chain: project > task group > task code > description
const seedTarget = async () => {
  await testDb.insert(schema.project).values({
    organizationId: testOrgId,
    displayNumber: 1,
    projectId: 1,
    title: "Alpha",
  });
  await testDb.insert(schema.taskGroup).values({ taskGroupId: 1, projectId: 1, code: "100" });
  await testDb.insert(schema.taskCode).values({ taskCodeId: 10, taskGroupId: 1, code: "101" });
  await testDb.insert(schema.description).values({
    descriptionId: DESCRIPTION_ID,
    taskCodeId: 10,
    label: "Pipeline A",
  });
};

// workbook shaped like the Eventor export: CONFIG tab + one event sheet
// flow: config tab (skipped) > title row > header row > events
const makeWorkbook = async (rows: (string | number)[][]) => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("CONFIG").addRow(["PIPELINE", "config"]);
  const sheet = workbook.addWorksheet("V001R");
  sheet.addRow(["TRAVIS PIPELINE EVENT LOG - V001R", "13/11/2026", "DS", "KP 0.000 to 0.900"]);
  sheet.addRow(HEADER);
  for (const row of rows) sheet.addRow(row);
  return Buffer.from(await workbook.xlsx.writeBuffer());
};

const EVENT_ROWS: (string | number)[][] = [
  ["08:00:00", "START OF SPAN", "", 0.15, 512345.1, 8123456.2, "", "", "", "", ""],
  ["08:05:00", "END OF SPAN", "", 0.2, 512400.4, 8123500.9, "", "", "", "", ""],
  ["08:10:00", "CP MEASUREMENT", "reading taken", 0.3, 512500.7, 8123600.3, "", "", "", "FP03-06", -1023],
];

// multipart import request: workbook + target + flags
const importWorkbook = async (
  buffer: Buffer,
  fields: Record<string, string> = {},
  authToken: string = token,
) => {
  const form = new FormData();
  form.set("file", new File([buffer], "eventor.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  form.set("descriptionId", String(DESCRIPTION_ID));
  for (const [key, value] of Object.entries(fields)) form.set(key, value);

  return app.request("/api/v1/pipeline/import", {
    method: "POST",
    headers: bearer(authToken),
    body: form,
  });
};

beforeAll(async () => {
  await ensureTestDatabase();
});

beforeEach(async () => {
  await truncateTestDatabase();
  await seedTarget();
  token = (await createTestUser()).token;
});

afterAll(async () => {
  await closeTestDatabase();
});

describe("pipeline import", () => {
  it("creates the pipeline result and one session per event sheet", async () => {
    const res = await importWorkbook(await makeWorkbook(EVENT_ROWS));
    const body = await json(res);

    expect(res.status).toBe(200);
    expect(body.data.sessions).toHaveLength(1);
    expect(body.data.sessions[0].sheetName).toBe("V001R");
    expect(body.data.sessions[0].eventCount).toBe(3);
    expect(body.data.warnings).toEqual([]);
  });

  it("links a span pair in both directions", async () => {
    const imported = await json(await importWorkbook(await makeWorkbook(EVENT_ROWS)));
    const sessionId = imported.data.sessions[0].sessionId;

    const res = await app.request(`/api/v1/pipeline/sessions/${sessionId}`, { headers: bearer(token) });
    const { data } = await json(res);

    expect(data.events).toHaveLength(3);
    expect(data.events[0].eventType).toBe("START OF SPAN");
    expect(data.events[0].pairId).toBe(data.events[1].eventId);
    expect(data.events[1].pairId).toBe(data.events[0].eventId);
    expect(data.events[2].pairId).toBeNull();
    expect(data.events[2].taskCode).toBe("FP03-06");
    expect(data.events[2].cpMv).toBe(-1023);
    expect(data.inspectedCount).toBe(1);
  });

  it("reports an existing sheet instead of duplicating it", async () => {
    await importWorkbook(await makeWorkbook(EVENT_ROWS));
    const res = await importWorkbook(await makeWorkbook(EVENT_ROWS));
    const body = await json(res);

    expect(body.data.sessions).toHaveLength(0);
    expect(body.data.warnings.map((w: { code: string }) => w.code)).toContain("session_exists");
  });

  it("replaces a sheet's events when asked", async () => {
    await importWorkbook(await makeWorkbook(EVENT_ROWS));
    const res = await importWorkbook(await makeWorkbook(EVENT_ROWS.slice(0, 1)), { replace: "true" });
    const body = await json(res);

    expect(body.data.sessions[0].eventCount).toBe(1);

    const sessions = await json(
      await app.request(`/api/v1/pipeline/sessions?descriptionId=${DESCRIPTION_ID}`, { headers: bearer(token) }),
    );
    expect(sessions.data.sessions).toHaveLength(1);
    expect(sessions.data.sessions[0].eventCount).toBe(1);
  });

  it("answers an empty result before any import", async () => {
    const res = await app.request(`/api/v1/pipeline/sessions?descriptionId=${DESCRIPTION_ID}`, {
      headers: bearer(token),
    });
    const body = await json(res);

    expect(res.status).toBe(200);
    expect(body.data).toEqual({ resultId: null, sessions: [] });
  });

  it("rejects a workbook that is not a file", async () => {
    const form = new FormData();
    form.set("descriptionId", String(DESCRIPTION_ID));
    const res = await app.request("/api/v1/pipeline/import", {
      method: "POST",
      headers: bearer(token),
      body: form,
    });

    expect(res.status).toBe(400);
  });

  // a blank table is filled by one sheet, keeping its id
  it("fills a blank table with the imported sheet", async () => {
    const blank = await app.request("/api/v1/pipeline/sessions", {
      method: "POST",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify({ descriptionId: DESCRIPTION_ID }),
    });
    const table = await json(blank);
    expect(blank.status).toBe(201);
    expect(table.data.sheetName).toBe("Table 1");

    const res = await importWorkbook(await makeWorkbook(EVENT_ROWS), { sessionId: String(table.data.sessionId) });
    const body = await json(res);
    expect(body.data.sessions).toHaveLength(1);
    expect(body.data.sessions[0].sessionId).toBe(table.data.sessionId);

    const sessions = await json(
      await app.request(`/api/v1/pipeline/sessions?descriptionId=${DESCRIPTION_ID}`, { headers: bearer(token) }),
    );
    expect(sessions.data.sessions).toHaveLength(1);
    expect(sessions.data.sessions[0].sheetName).toBe("V001R");
  });

  // Replacement consent protects manual rows and clips.
  it("preserves manual rows unless replacement is explicit", async () => {
    const blank = await json(await app.request("/api/v1/pipeline/sessions", {
      method: "POST",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify({ descriptionId: DESCRIPTION_ID }),
    }));
    const sessionId = blank.data.sessionId;
    await app.request(`/api/v1/pipeline/sessions/${sessionId}/events`, {
      method: "POST",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify({ eventType: "Manual", kp: 2 }),
    });
    await testDb.insert(schema.pipelineClip).values({ sessionId, sequence: 1, originalFileName: "shift.mp4" });
    const workbook = await makeWorkbook(EVENT_ROWS);
    const rejected = await importWorkbook(workbook, { sessionId: String(sessionId) });
    expect(rejected.status).toBe(409);
    const unchanged = await json(await app.request(`/api/v1/pipeline/sessions/${sessionId}`, { headers: bearer(token) }));
    expect(unchanged.data.events[0].eventType).toBe("Manual");
    const accepted = await importWorkbook(workbook, { sessionId: String(sessionId), replace: "true" });
    expect(accepted.status).toBe(200);
    const detail = await json(await app.request(`/api/v1/pipeline/sessions/${sessionId}`, { headers: bearer(token) }));
    expect(detail.data.events).toHaveLength(3);
    expect(detail.data.clips).toHaveLength(1);
  });

  // one table holds one sheet, so extra sheets are a client mistake
  it("rejects a workbook with two event sheets", async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("CONFIG").addRow(["PIPELINE", "config"]);
    for (const name of ["V001R", "V002R"]) {
      const sheet = workbook.addWorksheet(name);
      sheet.addRow([`TRAVIS PIPELINE EVENT LOG - ${name}`, "13/11/2026", "DS", "KP 0.000 to 0.900"]);
      sheet.addRow(HEADER);
      sheet.addRow(EVENT_ROWS[0]);
    }

    const res = await importWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()));
    expect(res.status).toBe(400);
  });
});

describe("pipeline sessions", () => {
  // numbering climbs per table, never reusing a name
  it("numbers blank tables in order", async () => {
    const names: string[] = [];
    for (const expected of ["Table 1", "Table 2"]) {
      const res = await app.request("/api/v1/pipeline/sessions", {
        method: "POST",
        headers: { ...bearer(token), "content-type": "application/json" },
        body: JSON.stringify({ descriptionId: DESCRIPTION_ID }),
      });
      const body = await json(res);
      expect(body.data.sheetName).toBe(expected);
      names.push(body.data.sheetName);
    }

    const sessions = await json(
      await app.request(`/api/v1/pipeline/sessions?descriptionId=${DESCRIPTION_ID}`, { headers: bearer(token) }),
    );
    expect(sessions.data.sessions.map((s: { sheetName: string }) => s.sheetName).sort()).toEqual(names);
    expect(sessions.data.sessions[0].eventCount).toBe(0);
  });
});

describe("pipeline events", () => {
  const seedSession = async () => {
    const imported = await json(await importWorkbook(await makeWorkbook(EVENT_ROWS)));
    return imported.data.sessions[0].sessionId as number;
  };

  it("appends, edits and deletes a manual row", async () => {
    const sessionId = await seedSession();

    const added = await app.request(`/api/v1/pipeline/sessions/${sessionId}/events`, {
      method: "POST",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify({ eventType: "Debris", kp: 0.45, comment: "small debris", startTime: "20:36:17", videoTimestampSec: 90000, remarks: "note\nsecond line" }),
    });
    const created = await json(added);
    expect(added.status).toBe(201);
    expect(created.data.rowIndex).toBe(3);
    expect(created.data).toMatchObject({ startTime: "20:36:17", videoTimestampSec: 90000, remarks: "note\nsecond line" });

    const edited = await app.request(`/api/v1/pipeline/events/${created.data.eventId}`, {
      method: "PATCH",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify({ eventType: "Debris removed", kp: 0.46, startTime: "00:00:00", videoTimestampSec: 0, remarks: "" }),
    });
    expect((await json(edited)).data).toMatchObject({ eventType: "Debris removed", startTime: "00:00:00", videoTimestampSec: 0, remarks: "" });
    for (const input of [{ startTime: "24:00:00" }, { videoTimestampSec: -1 }, { videoTimestampSec: 1.5 }]) {
      const rejected = await app.request(`/api/v1/pipeline/events/${created.data.eventId}`, {
        method: "PATCH", headers: { ...bearer(token), "content-type": "application/json" }, body: JSON.stringify(input),
      });
      expect(rejected.status).toBe(400);
    }

    const legacy = await app.request(`/api/v1/pipeline/events/${created.data.eventId}`, {
      method: "PATCH", headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify({ eventAt: "2026-12-04T12:34:56Z" }),
    });
    expect((await json(legacy)).data).toMatchObject({ eventAt: "2026-12-04T12:34:56.000Z", startTime: "12:34:56" });
    const cleared = await app.request(`/api/v1/pipeline/events/${created.data.eventId}`, {
      method: "PATCH", headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify({ eventAt: "2026-12-04T12:34:56Z", startTime: null, videoTimestampSec: null }),
    });
    expect((await json(cleared)).data).toMatchObject({ startTime: null, videoTimestampSec: null });

    const removed = await app.request(`/api/v1/pipeline/events/${created.data.eventId}`, {
      method: "DELETE",
      headers: bearer(token),
    });
    expect(removed.status).toBe(200);

    const detail = await json(
      await app.request(`/api/v1/pipeline/sessions/${sessionId}`, { headers: bearer(token) }),
    );
    expect(detail.data.events).toHaveLength(3);
  });

  // Renaming preserves events and rejects conflicting names.
  it("renames a table and checks name conflicts", async () => {
    const sessionId = await seedSession();
    const patch = (sheetName: string) => app.request(`/api/v1/pipeline/sessions/${sessionId}`, {
      method: "PATCH",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify({ sheetName }),
    });
    const renamed = await patch("  Survey A  ");
    expect(renamed.status).toBe(200);
    expect((await json(renamed)).data.sheetName).toBe("Survey A");
    const detail = await json(await app.request(`/api/v1/pipeline/sessions/${sessionId}`, {
      headers: bearer(token),
    }));
    expect(detail.data.sheetName).toBe("Survey A");
    expect(detail.data.events).toHaveLength(3);
    expect((await patch(" ")).status).toBe(400);
    expect((await patch("x".repeat(121))).status).toBe(400);
    const blank = await json(await app.request("/api/v1/pipeline/sessions", {
      method: "POST",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify({ descriptionId: DESCRIPTION_ID }),
    }));
    expect((await patch(blank.data.sheetName)).status).toBe(409);
    expect((await patch("Survey A")).status).toBe(200);
  });

  it("keeps other orgs out", async () => {
    const sessionId = await seedSession();
    await testDb.insert(schema.organization).values({ name: "outsider" }).onConflictDoNothing();
    const [otherOrg] = await testDb
      .select({ organizationId: schema.organization.organizationId })
      .from(schema.organization)
      .where(eq(schema.organization.name, "outsider"));
    if (!otherOrg) throw new Error("outsider org missing");
    const outsider = await createTestUser({ organizationId: otherOrg.organizationId });

    const res = await app.request(`/api/v1/pipeline/sessions/${sessionId}`, {
      headers: bearer(outsider.token),
    });
    expect(res.status).toBe(404);
    const renamed = await app.request(`/api/v1/pipeline/sessions/${sessionId}`, {
      method: "PATCH",
      headers: { ...bearer(outsider.token), "content-type": "application/json" },
      body: JSON.stringify({ sheetName: "Hidden" }),
    });
    expect(renamed.status).toBe(404);
  });
});

describe("pipeline clips", () => {
  const seedSession = async () => {
    const imported = await json(await importWorkbook(await makeWorkbook(EVENT_ROWS)));
    return imported.data.sessions[0].sessionId as number;
  };

  it("registers a clip and hands back a single PUT ticket", async () => {
    const sessionId = await seedSession();

    const res = await app.request(`/api/v1/pipeline/sessions/${sessionId}/clips`, {
      method: "POST",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify({
        fileName: "shift-1.mp4",
        contentType: "video/mp4",
        fileSizeBytes: 1024,
        kpStart: 0,
        kpEnd: 0.9,
      }),
    });
    const body = await json(res);

    expect(res.status).toBe(201);
    expect(body.data.mode).toBe("single");
    expect(body.data.fileName).toBe("shift-1.mp4");
    expect(body.data.url).toContain("clip-");

    const list = await json(
      await app.request(`/api/v1/pipeline/sessions/${sessionId}/clips`, { headers: bearer(token) }),
    );
    expect(list.data).toHaveLength(1);
    expect(list.data[0].uploadStatus).toBe("pending");
    expect(list.data[0].thumbnailUrl).toBeNull();
  });

  it("refuses a play url before the clip is ready", async () => {
    const sessionId = await seedSession();
    const created = await json(
      await app.request(`/api/v1/pipeline/sessions/${sessionId}/clips`, {
        method: "POST",
        headers: { ...bearer(token), "content-type": "application/json" },
        body: JSON.stringify({ fileName: "shift-1.mp4", contentType: "video/mp4", fileSizeBytes: 1024 }),
      }),
    );

    const res = await app.request(`/api/v1/pipeline/clips/${created.data.clipId}/url`, {
      headers: bearer(token),
    });
    expect(res.status).toBe(409);
  });

  it("drops the clip with the session", async () => {
    const sessionId = await seedSession();
    await app.request(`/api/v1/pipeline/sessions/${sessionId}/clips`, {
      method: "POST",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify({ fileName: "shift-1.mp4", contentType: "video/mp4", fileSizeBytes: 1024 }),
    });

    const res = await app.request(`/api/v1/pipeline/sessions/${sessionId}`, {
      method: "DELETE",
      headers: bearer(token),
    });
    expect(res.status).toBe(200);

    const clips = await testDb.select().from(schema.pipelineClip);
    expect(clips).toHaveLength(0);
  });
});

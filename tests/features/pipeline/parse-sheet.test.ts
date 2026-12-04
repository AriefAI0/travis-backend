import { expect, test } from "bun:test";
import ExcelJS from "exceljs";
import { parsePipelineWorkbook } from "../../../src/features/pipeline/parse-sheet";

// Reference columns retain clocks, durations, and notes.
test("pipeline reference columns round-trip into parsed fields", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Reference");
  sheet.addRow(["start_time", "event", "comment", "kp_km", "easting_m", "northing_m", "video_timestamp", "remarks"]);
  sheet.addRow([new Date("1899-12-30T20:36:17Z"), "Flange Tie In", "Line one\nLine two", 0.002, 774004.9, 529314.05, 58 / 86400, "note"]);
  sheet.addRow([0, "DEBRIS", "", 0.016, null, null, 25 / 24, ""]);
  const [parsed] = await parsePipelineWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()));
  expect(parsed!.warnings).toEqual([]);
  expect(parsed!.events[0]).toMatchObject({ startTime: "20:36:17", eventType: "Flange Tie In", videoTimestampSec: 58, remarks: "note", comment: "Line one\nLine two", kp: "0.002", taskCode: null, cpMv: null });
  expect(parsed!.events[1]).toMatchObject({ startTime: "00:00:00", videoTimestampSec: 90000 });
});

import ExcelJS from "exceljs";

import { AppError } from "../../lib/error";

// one parsed event row, ready for the DB
export type ParsedPipelineEvent = {
  eventType: string;
  eventAt: Date | null;
  startTime: string | null;
  videoTimestampSec: number | null;
  remarks: string;
  kp: string | null;
  easting: string | null;
  northing: string | null;
  comment: string;
  taskCode: string | null;
  cpMv: number | null;
  // index of the paired START row inside this sheet's events
  pairWith?: number;
};

export type ParsedPipelineSheet = {
  sheetName: string;
  hasHeaderRow: boolean;
  direction: string | null;
  kpDirection: "asc" | "desc";
  kpStart: string | null;
  kpEnd: string | null;
  sessionDate: Date | null;
  events: ParsedPipelineEvent[];
  warnings: PipelineImportWarning[];
};

export type PipelineImportWarning =
  | { code: "missing_header_row"; sheet: string }
  | { code: "skipped_rows"; sheet: string; rows: number[] }
  | { code: "unclosed_span"; sheet: string; rowIndex: number; kp: string | null }
  | { code: "end_before_start"; sheet: string; rowIndex: number; startKp: string | null; endKp: string | null }
  | { code: "session_exists"; sheet: string; sessionId: number }
  | { code: "empty_sheet"; sheet: string };

// column key > header matcher, in match order
const COLUMNS: [keyof ParsedColumns, RegExp][] = [
  ["eventAt", /^(?:start[\s_]*time|time(?:\s*\(UTC\))?)$/i],
  ["eventType", /^event(?:[\s_]*type)?$/i],
  ["comment", /^comment/i],
  ["kp", /^kp(?:_km|\s*\(km\))?$/i],
  ["easting", /^easting/i],
  ["northing", /^northing/i],
  ["taskCode", /^task\s*code/i],
  ["cpMv", /^cp\b/i],
  ["videoTimestampSec", /^video[\s_]*timestamp$/i],
  ["remarks", /^remarks$/i],
];

type ParsedColumns = {
  eventAt: number;
  eventType: number;
  comment: number;
  kp: number;
  easting: number;
  northing: number;
  taskCode: number;
  cpMv: number;
  videoTimestampSec: number;
  remarks: number;
};

// fallback: the workbook layout when no header row survives
const DEFAULT_COLUMNS: ParsedColumns = {
  eventAt: 1,
  eventType: 2,
  comment: 3,
  kp: 4,
  easting: 5,
  northing: 6,
  taskCode: 10,
  cpMv: 11,
  videoTimestampSec: 7,
  remarks: 8,
};

// span and bend pairs: opener regex > family
const OPENERS: [RegExp, string][] = [
  [/^START OF SPAN/, "span"],
  [/^START (?:SAG )?BEND/, "bend"],
  [/^CENTER(?: OF)? BEND/, "bend"],
];

const CLOSERS: [RegExp, string][] = [
  [/^END OF SPAN/, "span"],
  [/^END (?:SAG )?BEND/, "bend"],
];

// cell > text; handles formulas, rich text and hyperlinks
const cellText = (cell: ExcelJS.Cell | undefined): string => {
  const value = cell?.value;
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "object") return "";

  if ("richText" in value && Array.isArray(value.richText)) {
    return value.richText.map((part) => part.text).join("").trim();
  }
  if ("text" in value && typeof value.text === "string") return value.text.trim();
  if ("result" in value && value.result !== undefined && value.result !== null) {
    return String(value.result).trim();
  }
  return "";
};

// cell > finite number, null when blank or unparseable
const cellNumber = (cell: ExcelJS.Cell | undefined): number | null => {
  const raw = cell?.value;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  const text = cellText(cell).replace(/,/g, "");
  if (!text) return null; // blank cell: Number("") would read as zero
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
};

// Excel serial (days since 1899-12-30) > Date; a bare time-of-day stays unknown
const serialToDate = (serial: number) =>
  new Date(Date.UTC(1899, 11, 30) + Math.round(serial * 86_400_000));

// cell > Date: Date cells, full serials, ISO strings and M/D/YYYY strings
const cellDate = (cell: ExcelJS.Cell | undefined): Date | null => {
  const raw = cell?.value;
  if (raw instanceof Date) return raw;
  if (typeof raw === "number") return raw >= 1 ? serialToDate(raw) : null;

  const text = cellText(cell);
  if (!text) return null;

  const iso = /(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(text);
  if (iso) {
    const [, y, m, d, hh = "0", mm = "0", ss = "0"] = iso;
    const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss)));
    return Number.isNaN(date.getTime()) ? null : date;
  }

  const us = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(text);
  if (us) {
    const date = new Date(Date.UTC(Number(us[3]), Number(us[1]) - 1, Number(us[2])));
    return Number.isNaN(date.getTime()) ? null : date;
  }

  return null;
};

// Excel clocks and durations become whole seconds.
const cellSeconds = (cell: ExcelJS.Cell | undefined, duration: boolean): number | null => {
  let raw = cell?.value;
  if (raw && typeof raw === "object" && "result" in raw) raw = raw.result as ExcelJS.CellValue;
  let seconds: number;
  if (raw instanceof Date) {
    seconds = duration
      ? Math.round((raw.getTime() - Date.UTC(1899, 11, 30)) / 1000)
      : raw.getUTCHours() * 3600 + raw.getUTCMinutes() * 60 + raw.getUTCSeconds();
  } else if (typeof raw === "number") {
    seconds = Math.round((duration ? raw : raw % 1) * 86400);
  } else {
    const match = /^(\d+):([0-5]\d)(?::([0-5]\d))?$/.exec(cellText(cell));
    if (!match) return null;
    seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0);
  }
  if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > 2147483647) return null;
  if (!duration && seconds >= 86400) return null;
  return seconds;
};

// numeric column > string with 3 decimals
const kpText = (cell: ExcelJS.Cell | undefined, min: number, max: number): string | null => {
  const value = cellNumber(cell);
  if (value === null || value < min || value > max) return null;
  return value.toFixed(3);
};

// row > column map from the header labels; null when this is not the header row
const readHeader = (row: ExcelJS.Row): ParsedColumns | null => {
  const found: Partial<ParsedColumns> = {};

  row.eachCell({ includeEmpty: false }, (cell, columnNumber) => {
    const label = cellText(cell);
    if (!label) return;
    for (const [key, matcher] of COLUMNS) {
      if (found[key] === undefined && matcher.test(label)) {
        found[key] = columnNumber;
        return;
      }
    }
  });

  if (found.eventType === undefined || found.kp === undefined) return null;
  // Missing optional columns must not read neighbors.
  return Object.fromEntries(
    Object.keys(DEFAULT_COLUMNS).map((key) => [key, found[key as keyof ParsedColumns] ?? -1]),
  ) as ParsedColumns;
};

// title row > direction, KP range and date; everything optional
const readTitle = (row: ExcelJS.Row | undefined) => {
  const values = row ? (row.values as ExcelJS.CellValue[]) : [];
  const text = values
    .slice(1)
    .map((value) => (value === null || value === undefined ? "" : String(value)))
    .join(" ");

  const direction = /\b(DS|NS)\b/i.exec(text)?.[1]?.toUpperCase() ?? null;
  const range = /(\d+(?:\.\d+)?)\s*(?:km)?\s*(?:to|[-–])\s*(?:kp)?\s*(\d+(?:\.\d+)?)/i.exec(text);

  return {
    direction,
    kpStart: range?.[1] ? Number(range[1]).toFixed(3) : null,
    kpEnd: range?.[2] ? Number(range[2]).toFixed(3) : null,
    sessionDate: cellDate(row?.getCell(2)) ?? cellDate(row?.getCell(1)),
  };
};

// events > pair the span/bend START and END rows
// flow: opener > push index > closer > pop > link both directions
const pairEvents = (
  events: ParsedPipelineEvent[],
  warnings: PipelineImportWarning[],
  sheet: string,
  kpDirection: "asc" | "desc",
) => {
  const open = new Map<string, number[]>();

  for (const [index, event] of events.entries()) {
    const normalizedType = event.eventType.toUpperCase();
    const opener = OPENERS.find(([matcher]) => matcher.test(normalizedType));
    if (opener) {
      const stack = open.get(opener[1]) ?? [];
      // a bend centre belongs to the bend already open, it does not open one
      const isCentre = /^CENTER/.test(normalizedType);
      if (!isCentre || stack.length === 0) {
        stack.push(index);
        open.set(opener[1], stack);
      }
      continue;
    }

    const closer = CLOSERS.find(([matcher]) => matcher.test(normalizedType));
    if (!closer) continue;

    const stack = open.get(closer[1]) ?? [];
    const startIndex = stack.pop();
    open.set(closer[1], stack);

    // flow: END without START > warn > keep the row unpaired
    if (startIndex === undefined) {
      const startKp = event.kp;
      warnings.push({
        code: "end_before_start",
        sheet,
        rowIndex: index,
        startKp: null,
        endKp: startKp,
      });
      continue;
    }

    const start = events[startIndex];
    if (!start) continue;
    event.pairWith = startIndex;
    start.pairWith = index;

    // a reverse run legitimately ends at a lower KP
    if (kpDirection === "asc" && start.kp && event.kp && Number(event.kp) <= Number(start.kp)) {
      warnings.push({
        code: "end_before_start",
        sheet,
        rowIndex: index,
        startKp: start.kp,
        endKp: event.kp,
      });
    }
  }

  // leftovers: a START with no END before the sheet ends
  for (const stack of open.values()) {
    for (const index of stack) {
      warnings.push({
        code: "unclosed_span",
        sheet,
        rowIndex: index,
        kp: events[index]?.kp ?? null,
      });
    }
  }
};

// one worksheet > one pipeline session
const parseSheet = (sheet: ExcelJS.Worksheet): ParsedPipelineSheet => {
  const warnings: PipelineImportWarning[] = [];
  let columns: ParsedColumns | null = null;
  let headerRowNumber = 0;

  // scan the first rows for the header, at most 10 deep
  for (let number = 1; number <= Math.min(sheet.rowCount, 10); number += 1) {
    const found = readHeader(sheet.getRow(number));
    if (found) {
      columns = found;
      headerRowNumber = number;
      break;
    }
  }

  if (!columns) {
    columns = DEFAULT_COLUMNS;
    warnings.push({ code: "missing_header_row", sheet: sheet.name });
  }

  // flow: first pass the rows, then the title range decides the direction
  const title = readTitle(headerRowNumber > 1 ? sheet.getRow(1) : undefined);

  const events: ParsedPipelineEvent[] = [];
  const skipped: number[] = [];
  const firstDataRow = headerRowNumber > 0 ? headerRowNumber + 1 : 1;

  // flow: each row > cells > event row, blank rows skipped silently
  for (let number = firstDataRow; number <= sheet.rowCount; number += 1) {
    const row = sheet.getRow(number);
    // Read only columns present in this worksheet.
    const cell = (key: keyof ParsedColumns) => columns[key] > 0 ? row.getCell(columns[key]) : undefined;
    const eventType = cellText(cell("eventType")).replace(/\s+/g, " ").trim();
    const kp = kpText(cell("kp"), -1, 10_000);

    if (!eventType) {
      // a KP without an event is a dropped row the operator should see
      if (kp) skipped.push(number);
      continue;
    }

    const cpMv = cellNumber(cell("cpMv"));
    const startSeconds = cellSeconds(cell("eventAt"), false);
    const clock = startSeconds === null ? null : new Date(startSeconds * 1000).toISOString().slice(11, 19);

    events.push({
      eventType,
      eventAt: null,
      startTime: clock,
      videoTimestampSec: cellSeconds(cell("videoTimestampSec"), true),
      remarks: cellText(cell("remarks")),
      kp,
      easting: kpText(cell("easting"), -1_000_000, 1_000_000),
      northing: kpText(cell("northing"), -1_000_000, 1_000_000),
      comment: cellText(cell("comment")),
      taskCode: cellText(cell("taskCode")) || null,
      cpMv: cpMv === null ? null : Math.round(cpMv),
    });
  }

  if (skipped.length > 0) warnings.push({ code: "skipped_rows", sheet: sheet.name, rows: skipped });
  if (events.length === 0) warnings.push({ code: "empty_sheet", sheet: sheet.name });

  const firstKp = events.find((event) => event.kp)?.kp ?? null;
  const lastKp = [...events].reverse().find((event) => event.kp)?.kp ?? null;
  const kpStart = title.kpStart ?? firstKp;
  const kpEnd = title.kpEnd ?? lastKp;
  const kpDirection =
    kpStart && kpEnd && Number(kpEnd) < Number(kpStart) ? "desc" : "asc";

  pairEvents(events, warnings, sheet.name, kpDirection);

  return {
    sheetName: sheet.name,
    hasHeaderRow: headerRowNumber > 0,
    direction: title.direction,
    kpDirection,
    kpStart,
    kpEnd,
    sessionDate: title.sessionDate,
    events,
    warnings,
  };
};

// workbook bytes > parsed sessions; `sheet` limits the import to one tab
export const parsePipelineWorkbook = async (
  buffer: Buffer,
  options: { sheet?: string } = {},
): Promise<ParsedPipelineSheet[]> => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

  const sheets = workbook.worksheets.filter(
    // config tabs and explicitly filtered tabs never become sessions
    (sheet) => !/config/i.test(sheet.name) && (!options.sheet || sheet.name === options.sheet),
  );

  // one workbook is one table, so a second data sheet has nowhere to land
  if (sheets.length > 1) {
    const names = sheets.map((sheet) => sheet.name).join(", ");
    throw new AppError(
      400,
      "validation_error",
      `file: one sheet per workbook (found ${sheets.length}: ${names})`,
    );
  }

  return sheets.map(parseSheet);
};

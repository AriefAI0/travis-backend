// Turn one gathered type into the workbook the user opens.
//
// Each inspection type ships its own workbook, so it opens on one sheet. The
// cells stay typed, so sorting and filtering work on the value, not its text.
// flow: gathered sheet > typed rows > xlsx buffer

import ExcelJS from "exceljs";

import {
  type ExcelCell,
  type ExcelColumn,
  type ExcelRow,
  type ExcelSheet,
} from "../../db/services/excel-export-data.service";

export type MediaLevel = "raw" | "images" | "clips";

// Safe as a file name: lowercase, runs of non-alphanumerics to `_`.
const sanitizeStem = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "") || "export";

// The project and the day, safe as a file name.
export const exportStem = (projectTitle: string, day: Date): string =>
  `${sanitizeStem(projectTitle)}_${day.toISOString().slice(0, 10)}`;

// The stem that ships: a typed name stands alone, a blank one falls back to
// the project and the build day.
export const shippedStem = (name: string, projectTitle: string, day: Date): string => {
  const typed = name.trim();
  return typed ? sanitizeStem(typed) : exportStem(projectTitle, day);
};

// `travity_field_a_2026-10-24.xlsx` or `.zip`: the whole export's name. Every
// zip package takes `zip`; only a bare workbook takes `xlsx`.
export const exportFilename = (stem: string, kind: "xlsx" | "zip"): string => `${stem}.${kind}`;

// A raw export opens straight from the download only when no typed name asks
// for a folder and at most one sheet ships.
export const bareWorkbook = (name: string, typesWithRows: number): boolean =>
  !name.trim() && typesWithRows <= 1;

// UTC build stamp for a file name: Windows rejects a colon.
export const buildStamp = (generatedAt: Date): string =>
  `${generatedAt.toISOString().slice(0, 19).replace("T", "_").replace(/:/g, "-")}_UTC`;

// `GVI_2026-10-24_14-30-45_UTC.xlsx`: the type leads, because Excel refuses
// to open two files with one name at once. The build time keeps two exports
// of one type apart.
export const typeFilename = (type: string, generatedAt: Date): string =>
  `${type}_${buildStamp(generatedAt)}.xlsx`;

export type WorkbookOptions = {
  generatedAt?: Date;
  // absent on a raw export: no media ships, so no media columns
  media?: Map<number, MediaCells>;
  sheets?: ExcelSheet[];
};

// A result's shipped media, as the sheet names it. A path runs from the
// workbook, which sits beside the images and clips folders.
export type MediaCells = {
  imageFolder: string;
  images: number;
  clipFolder: string;
  clips: number;
};

// Plain folder references close the sheet. No link, no picture.
const MEDIA_COLUMNS: ExcelColumn[] = [
  { key: "image_folder", label: "Images folder", type: "text" },
  { key: "images", label: "Images", type: "number" },
  { key: "clip_folder", label: "Clips folder", type: "text" },
  { key: "clips", label: "Clips", type: "number" },
];

// Excel refuses a sheet name past 31 chars and forbids these characters.
const sheetName = (name: string) =>
  name.replace(/[\\/*?:[\]]/g, "-").slice(0, 31);

// Column width from the heading, with a floor for the type's values.
const widthFor = (column: ExcelColumn) => Math.min(40, Math.max(10, column.label.length + 4));

// Excel shows only the day without this, and the reading time matters.
const DATE_FMT = "yyyy-mm-dd hh:mm:ss";

// Header cells, widths, and the autofilter over the full header range.
const layOut = (sheet: ExcelJS.Worksheet, columns: ExcelColumn[]) => {
  sheet.columns = columns.map((column) => ({
    header: column.label,
    key: column.key,
    width: widthFor(column),
  }));
  // no column split: the sheet reads as one flat table (user, 2026-10-24)
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: Math.max(1, columns.length) },
  };
  sheet.getRow(1).font = { bold: true };
};

// One typed cell. Empty stays empty, so Excel shows a blank, not a zero.
const cellValue = (value: ExcelCell | undefined) =>
  value === null || value === undefined ? null : value;

// A data sheet: header plus one row per reading, in gather order.
const addDataSheet = (
  workbook: ExcelJS.Workbook,
  name: string,
  columns: ExcelColumn[],
  rows: ExcelRow[],
) => {
  const base = sheetName(name).replace(/^'+|'+$/g, "") || "Table";
  let unique = base;
  let suffix = 1;
  while (workbook.worksheets.some((sheet) => sheet.name.toLowerCase() === unique.toLowerCase())) {
    const tail = ` (${++suffix})`;
    unique = `${base.slice(0, 31 - tail.length)}${tail}`;
  }
  const sheet = workbook.addWorksheet(unique);
  layOut(sheet, columns);

  for (const row of rows) {
    const added = sheet.addRow(columns.map((column) => cellValue(row.cells[column.key])));

    // a date cell needs its format, else Excel hides the time
    columns.forEach((column, index) => {
      const cell = added.getCell(index + 1);
      if (column.type === "date" && cell.value instanceof Date) cell.numFmt = DATE_FMT;
      if (column.numFmt) cell.numFmt = column.numFmt;
    });
  }

  return sheet;
};

// Write typed sheets into one workbook.
export const writeTypeWorkbook = async (
  sheet: ExcelSheet,
  options: WorkbookOptions = {},
): Promise<Buffer> => {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "travis";
  workbook.created = options.generatedAt ?? new Date();

  for (const table of options.sheets ?? [sheet]) {
    const media = options.media;
    const columns = media ? [...table.columns, ...MEDIA_COLUMNS] : table.columns;
    // Each reading keeps its media references.
    const rows = media
      ? table.rows.map((row) => {
          const cells = media.get(row.resultId);
          return cells
            ? {
                ...row,
                cells: {
                  ...row.cells,
                  image_folder: cells.imageFolder,
                  images: cells.images,
                  clip_folder: cells.clipFolder,
                  clips: cells.clips,
                },
              }
            : row;
        })
      : table.rows;

    addDataSheet(workbook, table.sheet, columns, rows);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
};

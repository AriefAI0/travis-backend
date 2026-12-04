import { db, type DbOrTx } from "../../db/client";
import { AppError, notFound } from "../../lib/error";
import { pipelineClipObjectKey } from "../../lib/minio_storage/paths";
import { findProjectById } from "../../db/repositories/project.repository";
import { findResultById } from "../../db/repositories/result.repository";
import {
  findPipelineSessionById,
  listPipelineClipRecordsBySessionId,
  listPipelineEventRecordsBySessionId,
} from "../../db/repositories/pipeline.repository";
import type { ExcelColumn, ExcelRow, ExcelSheet } from "../../db/services/excel-export-data.service";

// The fixed pipeline columns the app shows, in the same order.
const PIPELINE_COLUMNS: ExcelColumn[] = [
  { key: "event_type", label: "Event Type", type: "text" },
  { key: "kp", label: "KP", type: "number" },
  { key: "event_at", label: "Time", type: "date" },
  { key: "easting", label: "Easting", type: "number" },
  { key: "northing", label: "Northing", type: "number" },
  { key: "cp_mv", label: "CP (mV)", type: "number" },
  { key: "comment", label: "Comment", type: "text" },
  { key: "task_code", label: "Task Code", type: "text" },
];

export type PipelineExportData = {
  projectTitle: string;
  sheet: ExcelSheet;
  sheets: ExcelSheet[];
  // stored clips that can go into the zip, in display order
  clips: { fileName: string; key: string }[];
};

export type PipelineExportScope = { sessionId: number; sessionIds?: number[]; projectId?: number };

// `pipeline:<id>` rides in the export's targets, so no extra column is needed.
export const pipelineScopeOf = (targets: string[]): PipelineExportScope | null => {
  if (!targets.some((target) => target.startsWith("pipeline:"))) return null;
  if (targets.some((target) => !/^pipeline:[1-9]\d*$/.test(target))) {
    throw new AppError(400, "validation_error", "Pipeline exports accept only pipeline session targets");
  }
  const sessionIds = [...new Set(targets.map((target) => Number(target.split(":")[1])))];
  if (sessionIds.some((id) => !Number.isSafeInteger(id))) {
    throw new AppError(400, "validation_error", "Pipeline session ids must be safe integers");
  }
  return { sessionId: sessionIds[0]!, sessionIds };
};

// one session's event log as a sheet, plus the clips it carries
// flow: session > result > project guard > events + clips > sheet
export const gatherPipelineExport = async (
  scope: PipelineExportScope,
  organizationId: number,
  database: DbOrTx = db,
): Promise<PipelineExportData> => {
  const ids = scope.sessionIds ?? [scope.sessionId];
  if (ids.length > 1) {
    const tables = await Promise.all(ids.map((sessionId) =>
      gatherPipelineExport({ sessionId, projectId: scope.projectId }, organizationId, database),
    ));
    return {
      projectTitle: tables[0]!.projectTitle,
      sheet: tables[0]!.sheet,
      sheets: tables.flatMap((table) => table.sheets),
      clips: tables.flatMap((table, index) => table.clips.map((clip) => ({
        ...clip, fileName: `${ids[index]}/${clip.fileName}`,
      }))),
    };
  }
  const session = await findPipelineSessionById(scope.sessionId, database);
  if (!session) throw notFound("pipeline session");

  const result = await findResultById(session.resultId, database);
  if (!result || (scope.projectId !== undefined && result.projectId !== scope.projectId)) {
    throw notFound("pipeline session");
  }

  const project = await findProjectById(result.projectId, organizationId, database);
  if (!project) throw notFound("pipeline session");

  const events = await listPipelineEventRecordsBySessionId(session.sessionId, undefined, database);
  const rows: ExcelRow[] = events.map((event) => ({
    resultId: event.eventId,
    cells: {
      event_type: event.eventType,
      kp: numericOrNull(event.kp),
      event_at: event.eventAt,
      easting: numericOrNull(event.easting),
      northing: numericOrNull(event.northing),
      cp_mv: event.cpMv,
      comment: event.comment,
      task_code: event.taskCode,
    },
  }));

  const usedNames = new Set<string>();
  const clips = (await listPipelineClipRecordsBySessionId(session.sessionId, database))
    .filter((clip) => clip.uploadStatus === "ready" && clip.storageStem)
    .flatMap((clip) => {
      const key = pipelineClipObjectKey(clip.storageStem!, clip.clipId, clip.contentType ?? "");
      const original = (clip.originalFileName ?? `clip-${clip.clipId}`).split(/[\\/]/).pop() ?? "";
      const base = original.replace(/[<>:"|?*\x00-\x1f]/g, "_").replace(/^\.+$/, "") || `clip-${clip.clipId}`;
      const fileName = usedNames.has(base.toLowerCase()) ? `${clip.clipId}-${base}` : base;
      usedNames.add(fileName.toLowerCase());
      return key ? [{ fileName, key }] : [];
    });

  const sheet: ExcelSheet = {
    type: "PIPELINE",
    sheet: session.sheetName,
    columns: PIPELINE_COLUMNS,
    rows,
  };
  return { projectTitle: project.title, sheet, sheets: [sheet], clips };
};

// Postgres numeric arrives as text; an empty cell stays empty.
const numericOrNull = (value: string | null): number | null => {
  if (value === null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

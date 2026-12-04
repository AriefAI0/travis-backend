import { db, type DbOrTx } from "../../db/client";
import { notFound } from "../../lib/error";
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
  // stored clips that can go into the zip, in display order
  clips: { fileName: string; key: string }[];
};

export type PipelineExportScope = { sessionId: number };

// `pipeline:<id>` rides in the export's targets, so no extra column is needed.
export const pipelineScopeOf = (targets: string[]): PipelineExportScope | null => {
  const hit = targets.find((target) => /^pipeline:[1-9]\d*$/.test(target));
  return hit ? { sessionId: Number(hit.split(":")[1]) } : null;
};

// one session's event log as a sheet, plus the clips it carries
// flow: session > result > project guard > events + clips > sheet
export const gatherPipelineExport = async (
  scope: PipelineExportScope,
  organizationId: number,
  database: DbOrTx = db,
): Promise<PipelineExportData> => {
  const session = await findPipelineSessionById(scope.sessionId, database);
  if (!session) throw notFound("pipeline session");

  const result = await findResultById(session.resultId, database);
  if (!result) throw notFound("pipeline session");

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

  const clips = (await listPipelineClipRecordsBySessionId(session.sessionId, database))
    .filter((clip) => clip.uploadStatus === "ready" && clip.storageStem)
    .flatMap((clip) => {
      const key = pipelineClipObjectKey(clip.storageStem!, clip.clipId, clip.contentType ?? "");
      return key ? [{ fileName: clip.originalFileName ?? `clip-${clip.clipId}`, key }] : [];
    });

  return {
    projectTitle: project.title,
    sheet: {
      type: "PIPELINE",
      sheet: session.sheetName,
      columns: PIPELINE_COLUMNS,
      rows,
    },
    clips,
  };
};

// Postgres numeric arrives as text; an empty cell stays empty.
const numericOrNull = (value: string | null): number | null => {
  if (value === null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

import type { ParsedPipelineSheet, PipelineImportWarning } from "../../features/pipeline/parse-sheet";
import type { Caller } from "../../lib/caller";
import { AppError } from "../../lib/error";
import { db, type DbOrTx } from "../client";
import {
  deletePipelineEventsBySessionId,
  findPipelineSessionById,
  findPipelineSessionBySheet,
  updatePipelineSessionById,
} from "../repositories/pipeline.repository";
import {
  addPipelineEvents,
  addPipelineSession,
  getOrCreatePipelineResult,
  loadPipelineSessionForCaller,
  type PipelineTargetInput,
} from "./pipeline.service";

export type PipelineImportResult = {
  resultId: number;
  sessions: { sessionId: number; sheetName: string; eventCount: number }[];
  warnings: PipelineImportWarning[];
};

// parsed sheets > one session each, in one transaction per sheet
// flow: result > fill chosen table or reuse by name > replace events > link pairs
export const importPipelineSheets = async (
  input: { fileName: string; replace?: boolean; sessionId?: number },
  sheets: ParsedPipelineSheet[],
  target: PipelineTargetInput,
  caller: Caller,
  database: DbOrTx = db,
): Promise<PipelineImportResult> => {
  const resultRow = await getOrCreatePipelineResult(target, caller, database);
  if (!resultRow) throw new Error("pipeline result insert returned no row");

  // a blank table the app just made: fill it and take the sheet name
  const chosen = input.sessionId
    ? await loadPipelineSessionForCaller(input.sessionId, caller, database)
    : null;
  if (chosen && chosen.session.resultId !== resultRow.resultId) {
    throw new AppError(400, "validation_error", "sessionId does not belong to this pipeline");
  }

  const warnings: PipelineImportWarning[] = sheets.flatMap((sheet) => sheet.warnings);
  const sessions: PipelineImportResult["sessions"] = [];

  for (const sheet of sheets) {
    // an empty tab carries nothing worth a session row
    if (sheet.events.length === 0) continue;

    const existing = chosen
      ? await findPipelineSessionById(chosen.session.sessionId, database)
      : await findPipelineSessionBySheet(resultRow.resultId, sheet.sheetName, database);
    if (existing && !input.replace && !chosen) {
      warnings.push({ code: "session_exists", sheet: sheet.sheetName, sessionId: existing.sessionId });
      continue;
    }

    const fields = {
      direction: sheet.direction,
      kpDirection: sheet.kpDirection,
      kpStart: sheet.kpStart,
      kpEnd: sheet.kpEnd,
      sessionDate: sheet.sessionDate,
      sourceFileName: input.fileName,
    };

    // flow: begin > replace events or insert session > insert events > commit
    const sessionId = await database.transaction(async (tx) => {
      if (existing) {
        await deletePipelineEventsBySessionId(existing.sessionId, tx);
        await updatePipelineSessionById(
          existing.sessionId,
          { ...fields, sheetName: sheet.sheetName },
          tx,
        );
        await addPipelineEvents(existing.sessionId, sheet.events, tx);
        return existing.sessionId;
      }

      const created = await addPipelineSession(
        { resultId: resultRow.resultId, sheetName: sheet.sheetName, ...fields },
        tx,
      );
      await addPipelineEvents(created.sessionId, sheet.events, tx);
      return created.sessionId;
    });

    sessions.push({ sessionId, sheetName: sheet.sheetName, eventCount: sheet.events.length });
  }

  return { resultId: resultRow.resultId, sessions, warnings };
};

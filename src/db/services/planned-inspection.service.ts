import { db, type DbOrTx } from "../client";
import { listPlannedInspectionTypeCodesForTarget } from "../repositories/planned-inspection.repository";
import { AppError } from "../../lib/error";

// PIPELINE is exclusive: a pipeline row owns its own event log, so it never
// shares a target row with structure types.
// flow: list ticked types > guard requested type > throw 409
export const assertPlannedInspectionExclusivity = async (
  input: {
    projectId: number;
    descriptionId?: number;
    partCodeId?: number;
    inspectionTypeCode: string;
  },
  database: DbOrTx = db,
) => {
  const rows = await listPlannedInspectionTypeCodesForTarget(input, database);
  const wantsPipeline = input.inspectionTypeCode === "PIPELINE";
  const clash = wantsPipeline
    ? rows.some((row) => row.inspectionTypeCode !== "PIPELINE")
    : rows.some((row) => row.inspectionTypeCode === "PIPELINE");

  if (!clash) return;
  throw new AppError(
    409,
    "wrong_state",
    wantsPipeline
      ? "PIPELINE cannot be combined with another inspection type on the same row"
      : "A PIPELINE row cannot take another inspection type",
  );
};

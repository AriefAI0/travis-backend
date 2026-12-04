import type { CpDetail, CviDetail, DviDetail, FmdDetail, ScourDetail, GviDetail, BsiDetail, CgbDetail, RiserDetail, CiDetail, SeabedDetail, PiDetail, PiFindingDetail,
  InspectionTypeCode, ProjectResultSummaryRow, ResultEvidence, ResultMgiWithFindings, ResultSummaryDetail, SeabedFindingDetail,
  ResultFormState,
  CpPayloadInput, CviPayloadInput, DviPayloadInput, FmdPayloadInput, MgiPayloadInput, GviPayloadInput, ScourPayloadInput, BsiPayloadInput,
  CgbPayloadInput, RiserPayloadInput, CiPayloadInput, SeabedPayloadInput, PiPayloadInput } from "../../types/api";
import { eq } from "drizzle-orm";

import { inspectionPayloadSchema, type InspectionPayload } from "../../types/api";
import { formatResultValue } from "../../types/result-format";
import { db, type DbOrTx } from "../client";
import { AppError, notFound } from "../../lib/error";
import type { Caller } from "../../lib/caller";
import { findProjectById } from "../repositories/project.repository";
import { writeAudit } from "./audit.service";
import {
  getInspectionFormVersion,
  validateInspectionCustomValues,
} from "./inspection-form.service";
import { listResultImageSummariesByResultIds, mintTimelineThumbnailUrl } from "./result-media.service";
import { clipPlaybackUrl, listPlayableClipIds } from "./recording-playback.service";
import { listSessionsByIds } from "./session.service";
import { listVideoClipPlaybackByResultIds } from "./video.service";
import {
  createResultRecord,
  deleteResultById,
  findResultById,
  listResultRecords,
  listResultRecordsByProjectId,
  listResultRecordsBySessionId,
  lockResultRow,
  maxResultDisplayNumberBySessionId,
  updateResultById,
} from "../repositories/result.repository";
import {
  createResultImageRecord,
  deleteResultImageById,
  findResultImageById,
  listResultImageRecords,
  listResultImageRecordsByResultId,
  updateResultImageById,
} from "../repositories/result-image.repository";
import {
  result,
  resultImage,
  resultBsiClampMissingBolt,
  resultBsiClampMissingWasher,
  resultBsiHingeMissingBolt,
  resultBsiHingeMissingWasher,
  resultMgi,
  resultCp,
  resultFmd,
  resultScour,
  resultGvi,
  resultCvi,
  resultDvi,
  resultBsi,
  resultCgb,
  resultRiser,
  resultCi,
  resultSeabed,
  resultPipeline,
} from "../schema";


export type CreateResultImageInput = {
  resultId: number;
  // required: keys derive from the stem alone (no URL column remains)
  storageStem: string;
  remarks?: string | null;
};

const normalizeOptionalText = (value?: string | null) => {
  const trimmedValue = value?.trim();

  return trimmedValue ? trimmedValue : null;
};

const normalizeResultUpdate = (
  data: Partial<typeof result.$inferInsert>,
): Partial<typeof result.$inferInsert> => {
  const nextData: Partial<typeof result.$inferInsert> = {};


  if ("inspectionTypeCode" in data) {
    nextData.inspectionTypeCode = data.inspectionTypeCode;
  }

  if ("projectId" in data) {
    nextData.projectId = data.projectId;
  }


  if ("sessionId" in data) {
    nextData.sessionId = data.sessionId;
  }

  if ("remarks" in data) {
    nextData.remarks = normalizeOptionalText(data.remarks);
  }

  if ("masterEndMs" in data) {
    nextData.masterEndMs = data.masterEndMs;
  }

  if ("customValues" in data) {
    nextData.customValues = data.customValues;
  }

  if ("submittedPayload" in data) {
    nextData.submittedPayload = data.submittedPayload;
  }

  // the submit-time class; an allowlist miss drops it silently
  if ("resultClass" in data) {
    nextData.resultClass = data.resultClass;
  }

  // completed results re-pin to the form version live at stop time
  if ("inspectionFormId" in data) {
    nextData.inspectionFormId = data.inspectionFormId;
  }

  return nextData;
};

const normalizeResultImageUpdate = (
  data: Partial<typeof resultImage.$inferInsert>,
): Partial<typeof resultImage.$inferInsert> => {
  const nextData: Partial<typeof resultImage.$inferInsert> = {};

  if ("resultId" in data) {
    nextData.resultId = data.resultId;
  }

  if ("storageStem" in data) {
    if (data.storageStem === undefined || !data.storageStem.trim()) {
      throw new Error("Result image storage stem is required");
    }

    nextData.storageStem = data.storageStem;
  }

  if ("remarks" in data) {
    nextData.remarks = normalizeOptionalText(data.remarks);
  }

  return nextData;
};

import {
  createResultCp,
  getResultCpByResultId,
  listResultCpByResultIds,
} from "../repositories/result-cp.repository";
import {
  createResultFmd,
  getResultFmdByResultId,
  listResultFmdByResultIds,
} from "../repositories/result-fmd.repository";
import {
  createResultScour,
  getResultScourByResultId,
  listResultScourByResultIds,
} from "../repositories/result-scour.repository";
import {
  createResultGvi,
  getResultGviByResultId,
  listResultGviByResultIds,
} from "../repositories/result-gvi.repository";
import {
  createResultGviFinding,
  listResultGviFindingsByResultGviId,
  listResultGviFindingsByResultGviIds,
} from "../repositories/result-gvi-finding.repository";

import {
  createResultGviMgi,
  createResultGviMgiFinding,
  getResultGviMgiByResultId,
  listResultGviMgiFindingsByResultGviMgiId,
} from "../repositories/result-gvi-mgi.repository";


import {
  createBsiMissingParts,
  createResultBsi,
  getResultBsiByResultId,
  listBsiMissingParts,
  listResultBsiByResultIds,
} from "../repositories/result-bsi.repository";

import {
  createResultCvi,
  getResultCviByResultId,
  listResultCviByResultIds,
} from "../repositories/result-cvi.repository";

import {
  createResultCviPosition,
  getResultCviPositions,
  listResultCviPositionsByResultIds,
} from "../repositories/result-cvi-position.repository";

import {
  createResultCviFinding,
  listResultCviFindingsByResultId,
  listResultCviFindingsByResultIds,
} from "../repositories/result-cvi-finding.repository";

import {
  createResultDvi,
  getResultDviByResultId,
  listResultDviByResultIds,
} from "../repositories/result-dvi.repository";
import { 
  createResultDviPosition,
  getResultDviPositions,
} from "../repositories/result-dvi-position.repository";

import {
  createResultMgi,
  createResultMgiFinding,
  getResultMgiByResultId as fetchResultMgiByResultId,
  listResultMgiFindingsByResultMgiId,
  listResultMgiSummaryByResultIds,
} from "../repositories/result-mgi.repository";

import {
  createResultCgb,
  getResultCgbByResultId,
  listResultCgbByResultIds,
} from "../repositories/result-cgb.repository";


import {
  createResultRiser,
  getResultRiserByResultId,
  listResultRiserByResultIds,
} from "../repositories/result-riser.repository";


import {
  createResultCi,
  getResultCiByResultId,
  listResultCiByResultIds,
  createResultCiCpFinding,
  listResultCiCpFindingsByResultId,
  listResultCiCpFindingsByResultIds,
  createResultCiGviAssociatedPipe,
  listResultCiGviAssociatedPipesByResultId,
  listResultCiGviAssociatedPipesByResultIds,
} from "../repositories/result-ci.repository";


import {
  createResultSeabed,
  getResultSeabedByResultId,
  listResultSeabedByResultIds,
  createResultSeabedFinding,
  listResultSeabedFindingsByResultId,
  listResultSeabedFindingsByResultIds,
} from "../repositories/result-seabed.repository";

import {
  createResultPipeline,
  getResultPipelineByResultId,
  listResultPipelineByResultIds,
  createResultPipelineFinding,
  listResultPipelineFindingsByResultId,
  listResultPipelineFindingsByResultIds,
} from "../repositories/result-pipeline.repository";


/**
 * Dispatcher for typed detail tables (result_mgi, result_cp, result_fmd,
 * result_scour, result_gvi, result_cvi). Parses the payload union, rejects a
 * kind that disagrees with the result's inspection type, then writes through.
 */
// payload kind > result type code. "ci" is the one kind that does not
// upper-case onto its own code — a caisson inspection carries an "ci" payload.
const KIND_TO_TYPE_CODE: Record<InspectionPayload["kind"], InspectionTypeCode> = {
  gvi: "GVI",
  cvi: "CVI",
  dvi: "DVI",
  mgi: "MGI",
  cp: "CP",
  fmd: "FMD",
  scour: "SCOUR",
  bsi: "BSI",
  cgb: "CGB",
  riser: "RISER",
  ci: "CAISSON",
  seabed: "SEABED",
  pipeline: "PIPELINE",
};

/**
 * Parse a stop payload and check its kind agrees with the result's inspection
 * type. Shared by writeTypedDetail and the stop dry-run, so both fail alike.
 */
export const parseInspectionPayload = (
  inspectionTypeCode: InspectionTypeCode,
  payload: unknown,
  resultId: number,
): InspectionPayload => {
  const parsed = inspectionPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue ? issue.path.join(".") : "";
    throw new AppError(
      400,
      "payload_invalid",
      `payload: ${path ? `${path}: ` : ""}${issue?.message ?? "does not match any inspection payload shape"}`,
    );
  }

  const data = parsed.data;
  if (KIND_TO_TYPE_CODE[data.kind] !== inspectionTypeCode) {
    throw new AppError(
      400,
      "payload_type_mismatch",
      `result ${resultId} expects a ${inspectionTypeCode} payload, got kind "${data.kind}"`,
    );
  }

  return data;
};

export const writeTypedDetail = async (
  inspectionTypeCode: InspectionTypeCode,
  payload: unknown,
  resultId: number,
  database?: DbOrTx,
): Promise<void> => {
  const data = parseInspectionPayload(inspectionTypeCode, payload, resultId);

  switch (data.kind) {
    case "mgi":
      return writeMgiDetail(data, resultId, database);
    case "cp":
      return writeCpDetail(data, resultId, database);
    case "fmd":
      return writeFmdDetail(data, resultId, database);
    case "scour":
      return writeScourDetail(data, resultId, database);
    case "gvi":
      return writeGviDetail(data, resultId, database);
    case "cvi":
      return writeCviDetail(data, resultId, database);
    case "dvi":
      return writeDviDetail(data, resultId, database);
    case "bsi":
      return writeBsiDetail(data, resultId, database);
    case "cgb":
      return writeCgbDetail(data, resultId, database);
    case "riser":
      return writeRiserDetail(data, resultId, database);
    case "ci":
      return writeCiDetail(data, resultId, database);  
    case "seabed":
      return writeSeabedDetail(data, resultId, database);
    case "pipeline":
      return writePipelineDetail(data, resultId, database);  
  }
};

/**
 * MGI detail writer (Phase 3)
 */
const writeMgiDetail = async (
  payload: MgiPayloadInput,
  resultId: number,
  database?: DbOrTx,
): Promise<void> => {
  // flow: insert result_mgi > insert findings, one tx
  const run = async (tx: DbOrTx): Promise<void> => {
    const resultMgi = await createResultMgi(
      {
        resultId,
        noMgObserved: payload.noMgObserved ? 1 : 0,
        criteriaPreset: payload.criteria.preset,
      },
      tx,
    );

    if (!resultMgi) {
      throw new Error("Failed to create MGI detail");
    }

    // Insert findings
    for (const [i, finding] of payload.findings.entries()) {
      await createResultMgiFinding(
        {
          resultMgiId: resultMgi.resultId,
          growthType: finding.growthType,
          species: finding.species,
          speciesOtherText: finding.speciesOtherText ?? null,
          coveragePercent: finding.coveragePercent,
          thicknessMm: finding.thicknessMm,
          remarks: finding.remarks ?? null,
          sortOrder: i,
        },
        tx,
      );
    }
  };

  return database ? run(database) : db.transaction(run);
};

/**
 * CP detail writer (Phase 4)
 */
const writeCpDetail = async (
  payload: CpPayloadInput,
  resultId: number,
  database?: DbOrTx,
): Promise<void> => {
  await createResultCp(
    {
      resultId,
      anodeType: payload.anodeType,
      voltageMv: payload.voltageMv,
      depletion: payload.depletion,
      anodeWidth: payload.anodeWidth ?? null,
      anodeHeight: payload.anodeHeight ?? null,
      anodeLength: payload.anodeLength ?? null,
      widestPit: payload.widestPit ?? null,
      deepestPit: payload.deepestPit ?? null,
    },
    database,
  );
};

/**
 * FMD detail writer (Phase 5)
 */
const writeFmdDetail = async (
  payload: FmdPayloadInput,
  resultId: number,
  database?: DbOrTx,
): Promise<void> => {
  await createResultFmd(
    {
      resultId,
      depthEl: payload.depthEl,
      initialAttempt: payload.initialAttempt,
      additionalAttempt1: payload.additionalAttempt1,
      additionalAttempt2: payload.additionalAttempt2,
      additionalAttempt3: payload.additionalAttempt3,
    },
    database,
  );
};

/**
 * Scour detail writer (Phase 5)
 */
const writeScourDetail = async (
  payload: ScourPayloadInput,
  resultId: number,
  database?: DbOrTx,
): Promise<void> => {
  await createResultScour(
    {
      resultId,
      locationLeg1: payload.locationLeg1,
      locationLeg2: payload.locationLeg2,
      dimA: payload.dimA,
      dimB: payload.dimB,
      dimC: payload.dimC,
      expLeg1: payload.expLeg1,
      expLeg2: payload.expLeg2,
      heightExpLeg1: payload.heightExpLeg1,
      heightExpLeg2: payload.heightExpLeg2,
    },
    database,
  );
};


/**
 * GVI detail writer (Phase 6)
 * Creates the GVI record, CP findings, and optional MGI findings
 * within one transaction.
 */
const writeGviDetail = async (
  payload: GviPayloadInput,
  resultId: number,
  database?: DbOrTx,
): Promise<void> => {
  const run = async (tx: DbOrTx): Promise<void> => {
    // 1. Create the GVI parent record
    const resultGvi = await createResultGvi(
      {
        resultId,
        depthEl: payload.depthEl ?? null,
        condition: payload.condition,
      },
      tx,
    );

    if (!resultGvi) {
      throw new Error("Failed to create GVI detail");
    }

    // 2. Save CP findings
    for (const [index, finding] of (payload.gviCP ?? []).entries()) {
      await createResultGviFinding(
        {
          resultGviId: resultGvi.resultId,
          value: finding.value,
          remark: finding.remark,
          cpMethod: finding.method,
          sortOrder: index,
        },
        tx,
      );
    }

    // 3. Save embedded MGI findings when present
    const mgiFindings = payload.mgi ?? [];

    if (mgiFindings.length > 0) {
      const resultGviMgi = await createResultGviMgi(
        { resultId: resultGvi.resultId },
        tx,
      );

      if (!resultGviMgi) {
        throw new Error("Failed to create GVI MGI detail");
      }

      for (const [index, finding] of mgiFindings.entries()) {
        await createResultGviMgiFinding(
          {
            resultGviMgiId: resultGviMgi.resultId,
            depth: finding.depth,
            softCoveragePercent: finding.softCoveragePercent,
            hardCoveragePercent: finding.hardCoveragePercent,
            remarks: finding.remarks,
            sortOrder: index,
          },
          tx,
        );
      }
    }
  };

  return database ? run(database) : db.transaction(run);
};

/**
 * BSI detail writer — main row plus four missing-part lists, one tx
 */
const writeBsiDetail = async (
  payload: BsiPayloadInput,
  resultId: number,
  database?: DbOrTx,
): Promise<void> => {
  // flow: insert result_bsi > insert missing-part lists, one tx
  const run = async (tx: DbOrTx): Promise<void> => {
    const resultBsi = await createResultBsi(
      {
        resultId,
        clampType: payload.clampType,
        depthEl: payload.depthEl ?? null,
        clampBoltNutQuantity: payload.clampBoltNutQuantity ?? null,
        outboardClampCP: payload.outboardClampCP ?? null,
        cpAnomalyRecommendation: payload.CPAnomalyRecommendation,
        hingePin: payload.hingePin ?? null,
        hingeBoltNutQuantity: payload.hingeBoltNutQuantity ?? null,
        liners: payload.liners ?? null,
        inboardGapCondition: payload.inboardGapCondition,
        inboardEstimateGap: payload.inboardEstimateGap ?? null,
        inboardAlignmentCondition: payload.inboardAlignmentCondition,
        inboardMisalignedPosition: payload.inboardMisalignedPosition ?? null,
        inboardAnomalyRecommendation: payload.inboardAnomalyRecommendation,
        outboardGapCondition: payload.outboardGapCondition,
        outboardEstimateGap: payload.outboardEstimateGap ?? null,
        outboardAlignmentCondition: payload.outboardAlignmentCondition,
        outboardMisalignedPosition: payload.outboardMisalignedPosition ?? null,
        outboardAnomalyRecommendation: payload.outboardAnomalyRecommendation,
      },
      tx,
    );

    if (!resultBsi) {
      throw new Error("Failed to create BSI detail");
    }

    const withOrder = (parts: { position: string }[]) =>
      parts.map((part, index) => ({ resultId, position: part.position, sortOrder: index }));

    await createBsiMissingParts(resultBsiClampMissingBolt, withOrder(payload.clampMissingBolts), tx);
    await createBsiMissingParts(resultBsiClampMissingWasher, withOrder(payload.clampMissingWasher), tx);
    await createBsiMissingParts(resultBsiHingeMissingBolt, withOrder(payload.hingeMissingBolts), tx);
    await createBsiMissingParts(resultBsiHingeMissingWasher, withOrder(payload.hingeMissingWasher), tx);
  };

  return database ? run(database) : db.transaction(run);
};

/**
 * CVI detail writer
 */
const writeCviDetail = async (
  payload: CviPayloadInput,
  resultId: number,
  database?: DbOrTx,
): Promise<void> => {
  const run = async (tx: DbOrTx): Promise<void> => {
    // 1. Create the parent CVI record.
    await createResultCvi(
      {
        resultId,
        datumReference: payload.datumReference,
        nominalWallMm: payload.nominalWallMm ?? null,
      },
      tx,
    );

    // 2. Save CHORD and BRACE inspection positions.
    for (const member of payload.members) {
      for (const [index, position] of member.positions.entries()) {
        await createResultCviPosition(
          {
            resultId,
            memberType: member.memberType,
            clockPosition: position.clockPosition,
            utMm: position.utMm,
            findings: position.findings,
            sortOrder: index,
          },
          tx,
        );
      }
    }

    // 3. Save CP findings.
    for (const [index, finding] of payload.cpFindings.entries()) {
      await createResultCviFinding(
        {
          resultId,
          value: finding.value,
          remark: finding.remark,
          sortOrder: index,
        },
        tx,
      );
    }
  };

  return database ? run(database) : db.transaction(run);
};

/**
 * DVI detail writer (Phase 6)
 */
const writeDviDetail = async (
  payload: DviPayloadInput,
  resultId: number,
  database?: DbOrTx,
): Promise<void> => {
  // flow: insert result_cvi > insert positions, one tx
  const run = async (tx: DbOrTx): Promise<void> => {
    await createResultDvi(
      {
        resultId,
        datumReference: payload.datumReference,
        memberType: payload.memberType,
        cpPotentialMv: payload.cpPotentialMv,
      },
      tx,
    );

    for (const [index, position] of payload.positions.entries()) {
      await createResultDviPosition(
        {
          resultId,
          clockPosition: position.clockPosition,
          utMm: position.utMm,
          findings: position.findings,
          sortOrder: index,
        },
        tx,
      );
    }
  };

  return database ? run(database) : db.transaction(run);
};



/**
 * CGB detail writer
 */
const writeCgbDetail = async (
  payload: CgbPayloadInput,
  resultId: number,
  database?: DbOrTx,
): Promise<void> => {
  const run = async (tx: DbOrTx): Promise<void> => {
    await createResultCgb(
      {
        resultId,
        movement: payload.movement,
        remark: payload.remark,
        debris: payload.debris,
        debrisType: payload.debrisType,
      },
      tx,
    );
  };

  return database ? run(database) : db.transaction(run);
};



/**
 * RISER detail writer
 */
const writeRiserDetail = async (
  payload: RiserPayloadInput,
  resultId: number,
  database?: DbOrTx,
): Promise<void> => {
  const run = async (tx: DbOrTx): Promise<void> => {
    await createResultRiser(
      {
        resultId,
        touchdownDistanceFromRiserBend:
          payload.touchdownDistanceFromRiserBend?.toString() ?? null,
        riserBendDistanceToMudbraceMember:
          payload.riserBendDistanceToMudbraceMember?.toString() ?? null,
        riserBendHeightToSeabed:
          payload.riserBendHeightToSeabed?.toString() ?? null,
        coatingStatus: payload.coatingStatus,
        coatingCondition: payload.coatingCondition,
        kneeBrace: payload.kneeBrace,
        debris: payload.debris,
        debrisType: payload.debrisType,
        anomaly: payload.anomaly,
        recommendation: payload.recommendation,
        restrictedAccess: payload.restrictedAccess,
      },
      tx,
    );
  };

  return database ? run(database) : db.transaction(run);
};



/**
 * CAISSON detail writer
 */
const writeCiDetail = async (
  payload: CiPayloadInput,
  resultId: number,
  database?: DbOrTx,
): Promise<void> => {
  const run = async (tx: DbOrTx): Promise<void> => {
    // 1. Create the parent CAISSON record.
    await createResultCi(
      {
        resultId,
        visualDamage: payload.visualDamage,
        visualDamageRecommendation: payload.visualDamageRecommendation,
        debrisPresent: payload.debrisPresent,
        debrisRecommendation: payload.debrisRecommendation,
        gratingPresent: payload.gratingPresent,
        gratingBlockage: payload.gratingBlockage,
        gratingAnomalyRecommendation:
          payload.gratingAnomalyRecommendation,
        associatedPipesRecommendation:
          payload.associatedPipesRecommendation ?? "",
      },
      tx,
    );

    // 2. Save each CP finding.
    for (const finding of payload.cpFindings) {
      await createResultCiCpFinding(
        {
          resultId,
          cpMv: finding.cpMv?.toString() ?? null,
          remarks: finding.remarks,
        },
        tx,
      );
    }

    // 3. Save the associated-pipe positions; insertion order is the form order.
    for (const pipe of payload.gviAssociatedPipes ?? []) {
      await createResultCiGviAssociatedPipe(
        { resultId, position: pipe.position },
        tx,
      );
    }
  };

  return database ? run(database) : db.transaction(run);
};


const writeSeabedDetail = async (
  payload: SeabedPayloadInput,
  resultId: number,
  database?: DbOrTx,
): Promise<void> => {
  const run = async (tx: DbOrTx): Promise<void> => {
    await createResultSeabed(resultId, tx);

    for (const finding of payload.findings) {
      await createResultSeabedFinding(
        {
          resultId,
          rangeMeters: finding.rangeMeters?.toString() ?? null,
          fixes: finding.fixes,
          debris: finding.debris,
          debrisType: finding.debrisType,
        },
        tx,
      );
    }
  };

  if (database) {
    await run(database);
  } else {
    await db.transaction(run);
  }
};


const writePipelineDetail = async (
  payload: PiPayloadInput,
  resultId: number,
  database?: DbOrTx,
): Promise<void> => {
  const run = async (tx: DbOrTx): Promise<void> => {
    await createResultPipeline(
      {
        resultId,
        location: payload.location,
        depthEl: payload.depthEl?.toString() ?? null,
        orientation: payload.orientation,
      },
      tx,
    );

    for (const finding of payload.findings) {
      await createResultPipelineFinding(
        {
          resultId,
          ...finding,
        },
        tx,
      );
    }
  };

  if (database) {
    await run(database);
  } else {
    await db.transaction(run);
  }
};

// Ordinal assignment mirrors createSession. startInspection passes its own
// transaction, so that path gets a single attempt and the uniq
// (session_id, display_number) index is the backstop.

export const listResults = async (database?: DbOrTx) =>
  listResultRecords(database);

/* ---------- create: task-tree target columns ---------- */
export type CreateResultInput = {
  sessionId: number;
  projectId: number;
  inspectionTypeCode: InspectionTypeCode;
  descriptionId?: number;
  partCodeId?: number;
  layer: number;
  masterStartMs: number;
  inspectionFormId: number;
  remarks?: string | null;
};

// per-session ordinal mint; two retries cover a lost race on that unique key
export const createResult = async (
  data: CreateResultInput,
  database?: DbOrTx,
) => {
  const insertOnce = async (dbOrTx?: DbOrTx) => {
    const max = await maxResultDisplayNumberBySessionId(data.sessionId, dbOrTx);
    return createResultRecord(
      {
        sessionId: data.sessionId,
        projectId: data.projectId,
        inspectionTypeCode: data.inspectionTypeCode,
        descriptionId: data.descriptionId ?? null,
        partCodeId: data.partCodeId ?? null,
        layer: data.layer,
        masterStartMs: data.masterStartMs,
        inspectionFormId: data.inspectionFormId,
        displayNumber: (max ?? 0) + 1,
        remarks: normalizeOptionalText(data.remarks),
      },
      dbOrTx,
    );
  };

  if (database) {
    return insertOnce(database);
  }

  for (let attempt = 0; ; attempt++) {
    try {
      return await insertOnce();
    } catch (err) {
      const lostRace = attempt < 2 && String(err).includes("uq_result_session_display");
      if (!lostRace) throw err;
    }
  }
};

export const getResultById = async (resultId: number, database?: DbOrTx) =>
  findResultById(resultId, database);

/** Form-state read for Continue and the admin editor; null when gone. */
export const getResultFormState = async (
  resultId: number,
  database?: DbOrTx,
): Promise<ResultFormState | null> => {
  const row = await findResultById(resultId, database);
  if (!row) return null;

  const inspectionForm =
    row.inspectionFormId == null
      ? null
      : await getInspectionFormVersion(row.inspectionFormId, database);
  if (row.inspectionFormId != null && !inspectionForm) {
    throw new AppError(
      409,
      "form_version_missing",
      `result ${resultId} pins form ${row.inspectionFormId}, which does not exist`,
    );
  }

  return {
    resultId: row.resultId,
    remarks: row.remarks,
    customValues: (row.customValues as Record<string, unknown> | null) ?? null,
    layer: row.layer,
    inspectionTypeCode: row.inspectionTypeCode,
    sessionId: row.sessionId,
    masterEndMs: row.masterEndMs,
    submittedPayload: row.submittedPayload,
    resultClass: row.resultClass,
    inspectionFormId: row.inspectionFormId,
    inspectionForm,
    updatedAt: toIsoString(row.updatedAt),
  };
};

export type CorrectResultInput = {
  payload: unknown;
  remarks?: string | null;
  customValues?: Record<string, unknown>;
  expectedUpdatedAt: string;
};

// Clear the previous typed children before the new payload writes them.
// Parent-table deletes cascade every per-type finding row.
const clearTypedDetail = async (resultId: number, tx: DbOrTx): Promise<void> => {
  await tx.delete(resultMgi).where(eq(resultMgi.resultId, resultId));
  await tx.delete(resultCp).where(eq(resultCp.resultId, resultId));
  await tx.delete(resultFmd).where(eq(resultFmd.resultId, resultId));
  await tx.delete(resultScour).where(eq(resultScour.resultId, resultId));
  await tx.delete(resultGvi).where(eq(resultGvi.resultId, resultId));
  await tx.delete(resultCvi).where(eq(resultCvi.resultId, resultId));
  await tx.delete(resultDvi).where(eq(resultDvi.resultId, resultId));
  await tx.delete(resultBsi).where(eq(resultBsi.resultId, resultId));
  await tx.delete(resultCgb).where(eq(resultCgb.resultId, resultId));
  await tx.delete(resultRiser).where(eq(resultRiser.resultId, resultId));
  await tx.delete(resultCi).where(eq(resultCi.resultId, resultId));
  await tx.delete(resultSeabed).where(eq(resultSeabed.resultId, resultId));
  await tx.delete(resultPipeline).where(eq(resultPipeline.resultId, resultId));
};

// flow: fetch > org > lock > completed > stale check > validate > replace > audit
export const correctResult = async (
  resultId: number,
  input: CorrectResultInput,
  caller: Caller,
  database?: DbOrTx,
): Promise<ResultFormState> => {
  const run = async (tx: DbOrTx): Promise<ResultFormState> => {
    const initial = await getResultById(resultId, tx);
    if (!initial) throw notFound(`result ${resultId}`);
    if (!(await findProjectById(initial.projectId, caller.organizationId, tx))) {
      throw notFound(`result ${resultId}`);
    }
    if (initial.archivedAt !== null) throw notFound(`result ${resultId}`);

    const locked = await lockResultRow(resultId, tx);
    if (!locked) throw notFound(`result ${resultId}`);
    const row = await getResultById(resultId, tx);
    if (!row) throw notFound(`result ${resultId}`);

    if (row.masterEndMs === null) {
      throw new AppError(
        409,
        "result_not_completed",
        `result ${resultId} is an open inspection`,
      );
    }
    if (row.inspectionFormId === null) {
      throw new AppError(
        409,
        "form_version_missing",
        `result ${resultId} has no pinned inspection form`,
      );
    }

    const expected = new Date(input.expectedUpdatedAt);
    if (Number.isNaN(expected.getTime())) {
      throw new AppError(
        400,
        "validation_error",
        `expectedUpdatedAt: ${input.expectedUpdatedAt} is not an ISO date`,
      );
    }
    if (row.updatedAt.getTime() !== expected.getTime()) {
      throw new AppError(
        409,
        "result_conflict",
        `result ${resultId} changed at ${toIsoString(row.updatedAt)}`,
        { currentUpdatedAt: toIsoString(row.updatedAt) },
      );
    }

    parseInspectionPayload(row.inspectionTypeCode, input.payload, resultId);
    const form = await getInspectionFormVersion(row.inspectionFormId, tx);
    if (!form) {
      throw new AppError(
        409,
        "form_version_missing",
        `result ${resultId} pins form ${row.inspectionFormId}, which does not exist`,
      );
    }
    const storedValues = (row.customValues as Record<string, unknown> | null) ?? {};
    const values = await validateInspectionCustomValues(
      row.inspectionFormId,
      input.customValues ?? storedValues,
      tx,
    );

    await clearTypedDetail(resultId, tx);
    const update: Partial<typeof result.$inferInsert> = {
      submittedPayload: input.payload,
      customValues: values,
    };
    if (input.remarks !== undefined) update.remarks = input.remarks;
    const updated = await updateResult(resultId, update, tx);
    if (!updated) throw new Error(`failed to update result ${resultId}`);

    await writeTypedDetail(row.inspectionTypeCode, input.payload, resultId, tx);

    await writeAudit(
      {
        organizationId: caller.organizationId,
        userId: caller.userId,
        action: "modify",
        resourceType: "Result",
        resourceId: resultId,
        before: row,
        after: updated,
      },
      tx,
    );

    const saved = await getResultFormState(resultId, tx);
    if (!saved) throw new Error(`failed to read result ${resultId} after correction`);
    return saved;
  };

  return database ? run(database) : db.transaction(run);
};

const toIsoString = (value: Date) => value.toISOString();

export const listResultsBySessionId = async (
  sessionId: number,
  database?: DbOrTx,
) => listResultRecordsBySessionId(sessionId, database);


export const updateResult = async (
  resultId: number,
  data: Partial<typeof result.$inferInsert>,
  database?: DbOrTx,
) => updateResultById(resultId, normalizeResultUpdate(data), database);

/* =========================================================
   Event recorder — project results summary + result evidence
   ========================================================= */

export const listProjectSummary = async (
  projectId: number,
  database?: DbOrTx,
): Promise<ProjectResultSummaryRow[]> => {
  if (!Number.isInteger(projectId) || projectId < 1) {
    throw new Error("Project id must be a positive integer");
  }

  const results = await listResultRecordsByProjectId(projectId, database);

  if (results.length === 0) {
    return [];
  }

  // Group resultIds by code so each typed-detail table is read once (≤5 queries
  // regardless of row count) — same round-1/round-2 batching shape as getItemResultSidebar.
  const resultIdsByCode: Record<InspectionTypeCode, number[]> = {
    GVI: [],
    CVI: [],
    DVI: [],
    MGI: [],
    CP: [],
    FMD: [],
    SCOUR: [],
    BSI: [],
    CGB: [],
    RISER: [],
    CAISSON: [],
    SEABED: [],
    PIPELINE: [],
    RA: []
  };
  for (const resultRecord of results) {
    resultIdsByCode[resultRecord.inspectionTypeCode].push(resultRecord.resultId);
  }

  // round 1: detail rows; round 2: child lists for CVI/CAISSON/SEABED/PIPELINE
  const [gvi, cvi, dvi, mgi, cp, fmd, scour, bsi, cgb, riser, ci, seabed, pipeline, ciCpFindings, seabedFindings, pipelineFindings, cviPositions, cviFindings, gviFindings, ciPipes] = await Promise.all([
    listResultGviByResultIds(resultIdsByCode.GVI, database),
    listResultCviByResultIds(resultIdsByCode.CVI, database),
    listResultDviByResultIds(resultIdsByCode.DVI, database),
    listResultMgiSummaryByResultIds(resultIdsByCode.MGI, database),
    listResultCpByResultIds(resultIdsByCode.CP, database),
    listResultFmdByResultIds(resultIdsByCode.FMD, database),
    listResultScourByResultIds(resultIdsByCode.SCOUR, database),
    listResultBsiByResultIds(resultIdsByCode.BSI, database),
    listResultCgbByResultIds(resultIdsByCode.CGB, database),
    listResultRiserByResultIds(resultIdsByCode.RISER, database),
    listResultCiByResultIds(resultIdsByCode.CAISSON, database),
    listResultSeabedByResultIds(resultIdsByCode.SEABED, database),
    listResultPipelineByResultIds(resultIdsByCode.PIPELINE, database),
    listResultCiCpFindingsByResultIds(resultIdsByCode.CAISSON, database),
    listResultSeabedFindingsByResultIds(resultIdsByCode.SEABED, database),
    listResultPipelineFindingsByResultIds(resultIdsByCode.PIPELINE, database),
    listResultCviPositionsByResultIds(resultIdsByCode.CVI, database),
    listResultCviFindingsByResultIds(resultIdsByCode.CVI, database),
    listResultGviFindingsByResultGviIds(resultIdsByCode.GVI, database),
    listResultCiGviAssociatedPipesByResultIds(resultIdsByCode.CAISSON, database),
  ]);

  const detailFor = (
    resultRecord: (typeof results)[number],
  ): ResultSummaryDetail | null => {
    switch (resultRecord.inspectionTypeCode) {
      case "GVI": {
        const detail = gvi.get(resultRecord.resultId);
        if (!detail) return null;
        // the GVI tool shows depth and CP findings beside the condition
        return {
          depthEl: detail.depthEl,
          gviCp: (gviFindings.get(resultRecord.resultId) ?? [])[0]?.value ?? null,
          condition: detail.condition,
        };
      }

      case "CVI": {
        const detail = cvi.get(resultRecord.resultId);
        if (!detail) return null;
        // member type lives per position, CP per finding in the new model
        return {
          datumReference: detail.datumReference,
          memberTypes: (cviPositions.get(resultRecord.resultId) ?? []).map(
            (position) => position.memberType,
          ),
          cpValues: (cviFindings.get(resultRecord.resultId) ?? []).map(
            (finding) => finding.value,
          ),
        };
      }

      case "DVI": {
        const detail = dvi.get(resultRecord.resultId);
        return detail ? { 
          datumReference: detail.datumReference,
          memberType: detail.memberType,
          cpPotentialMv: detail.cpPotentialMv,
         } : null;
      }
      case "CP": {
        const detail = cp.get(resultRecord.resultId);
        return detail ? { 
          anodeType: detail.anodeType, 
          voltageMv: detail.voltageMv, 
          depletion: detail.depletion,
          anodeWidth: detail.anodeWidth,
          anodeHeight: detail.anodeHeight,
          anodeLength: detail.anodeLength,
          widestPit: detail.widestPit,
          deepestPit: detail.deepestPit 
        } : null;
      }
      case "FMD": {
        const detail = fmd.get(resultRecord.resultId);
        return detail ? { 
          initialAttempt: detail.initialAttempt,
         } : null;
      }
      case "SCOUR": {
        const detail = scour.get(resultRecord.resultId);
        return detail
          ? {
              locationLeg1: detail.locationLeg1,
              locationLeg2: detail.locationLeg2,
              expLeg1: detail.expLeg1,
              expLeg2: detail.expLeg2,
            }
          : null;
      }
      case "MGI": {
        const detail = mgi.get(resultRecord.resultId);
        return detail
          ? { noMgObserved: detail.noMgObserved, findingCount: detail.findingCount }
          : null;
      }
      case "BSI": {
        const detail = bsi.get(resultRecord.resultId);
        return detail ? { clampType: detail.clampType } : null;
      }


case "CGB": {
  const detail = cgb.get(resultRecord.resultId);

  return detail
    ? {
        movement: detail.movement,
        remark: detail.remark,
        debris: detail.debris,
        debrisType: detail.debrisType,
      }
    : null;
}

case "RISER": {
  const detail = riser.get(resultRecord.resultId);

  return detail
    ? {
        touchdownDistanceFromRiserBend:
          detail.touchdownDistanceFromRiserBend === null
            ? null
            : Number(detail.touchdownDistanceFromRiserBend),
        riserBendDistanceToMudbraceMember:
          detail.riserBendDistanceToMudbraceMember === null
            ? null
            : Number(detail.riserBendDistanceToMudbraceMember),
        riserBendHeightToSeabed:
          detail.riserBendHeightToSeabed === null
            ? null
            : Number(detail.riserBendHeightToSeabed),
        coatingStatus: detail.coatingStatus,
        coatingCondition: detail.coatingCondition,
        kneeBrace: detail.kneeBrace,
        debris: detail.debris,
        debrisType: detail.debrisType,
        anomaly: detail.anomaly,
        recommendation: detail.recommendation,
        restrictedAccess: detail.restrictedAccess,
      }
    : null;
}

case "CAISSON": {
  const detail = ci.get(resultRecord.resultId);
  const cpFindings = ciCpFindings.get(resultRecord.resultId) ?? [];

  return detail
    ? {
        visualDamage: detail.visualDamage,
        visualDamageRecommendation: detail.visualDamageRecommendation,
        debrisPresent: detail.debrisPresent,
        debrisRecommendation: detail.debrisRecommendation,
        gratingPresent: detail.gratingPresent,
        gratingBlockage: detail.gratingBlockage,
        gratingAnomalyRecommendation:
          detail.gratingAnomalyRecommendation,
        associatedPipesRecommendation:
          detail.associatedPipesRecommendation,
        associatedPipes: (ciPipes.get(resultRecord.resultId) ?? []).map(
          (pipe) => ({ position: pipe.position }),
        ),
        cpFindings: cpFindings.map(({ cpMv, remarks }) => ({
          cpMv,
          remarks,
        })),
      }
    : null;
}


case "SEABED": {
  const detail = seabed.get(resultRecord.resultId);
  const findings = seabedFindings.get(resultRecord.resultId) ?? [];

  return detail
    ? {
        seabedFindings: findings.map(
          ({ rangeMeters, fixes, debris, debrisType }) => ({
            rangeMeters:
              rangeMeters === null ? null : Number(rangeMeters),
            fixes,
            debris,
            debrisType,
          }),
        ),
      }
    : null;
}


case "PIPELINE": {
  const detail = pipeline.get(resultRecord.resultId);
  const findings = pipelineFindings.get(resultRecord.resultId) ?? [];

  return detail
    ? {
        location: detail.location,
        depthEl:
          detail.depthEl === null ? null : Number(detail.depthEl),
        orientation: detail.orientation,
        pipelineFindings: findings.map(
          ({
            category,
            damageDimensions,
            damageType,
            debrisType,
            debrisDescription,
            riserBendCondition,
            stabilizationType,
            stabilizationCondition,
            burialStart,
            burialEnd,
            freespansStart,
            freespansEnd,
            freespansLength,
            freespansHeight,
            leakType,
            leakDescription,
            crossingType,
            crossingContact,
            crossingGapDistance,
            crossingDamageMovement,
            featuresType,
            featuresCondition,
            anodeCpValue,
            anodeDepletion,
            anodeKp,
            remarks,
          }) => ({
            category,
            damageDimensions,
            damageType,
            debrisType,
            debrisDescription,
            riserBendCondition,
            stabilizationType,
            stabilizationCondition,
            burialStart,
            burialEnd,
            freespansStart,
            freespansEnd,
            freespansLength,
            freespansHeight,
            leakType,
            leakDescription,
            crossingType,
            crossingContact,
            crossingGapDistance,
            crossingDamageMovement,
            featuresType,
            featuresCondition,
            anodeCpValue,
            anodeDepletion,
            anodeKp,
            remarks,
          }),
        ),
      }
    : null;
}

    // unknown/RA codes carry no typed summary
    default:
      return null;
    }
  };

  return results.map((resultRecord) => ({
    resultId: resultRecord.resultId,
    createdAt: toIsoString(resultRecord.createdAt),
    inspectionTypeCode: resultRecord.inspectionTypeCode,
    // target ids replace the item-model ids
    descriptionId: resultRecord.descriptionId,
    partCodeId: resultRecord.partCodeId,
    remarks: resultRecord.remarks,
    resultValue: formatResultValue(
      resultRecord.inspectionTypeCode,
      detailFor(resultRecord),
    ),
    resultClass: resultRecord.resultClass,
    isRa: resultRecord.isRa,
  }));
};

export const getResultEvidence = async (
  resultId: number,
  database?: DbOrTx,
): Promise<ResultEvidence> => {
  if (!Number.isInteger(resultId) || resultId < 1) {
    throw new Error("Result id must be a positive integer");
  }

  const [clipsByResultId, imagesByResultId] = await Promise.all([
    listVideoClipPlaybackByResultIds([resultId], database),
    listResultImageSummariesByResultIds([resultId], database),
  ]);

  const resultClips = clipsByResultId.get(resultId) ?? [];
  const playableClipIds = await listPlayableClipIds(
    resultClips.map((clip) => clip.clipId),
    database,
  );

  const clips = await Promise.all(
    resultClips.map(async (clipPlayback) => ({
      clipId: clipPlayback.clipId,
      resultId: clipPlayback.resultId,
      startOffsetMs: clipPlayback.startOffsetMs,
      endOffsetMs: clipPlayback.endOffsetMs,
      durationMs: clipPlayback.durationMs,
      startEpochMs: clipPlayback.startEpochMs,
      endEpochMs: clipPlayback.endEpochMs,
      eventMarkers: clipPlayback.eventMarkers,
      contentType: clipPlayback.contentType,
      uploadStatus: clipPlayback.uploadStatus,
      sourceKind: clipPlayback.sourceKind,
      browserPlayable: clipPlayback.browserPlayable,
      videoUrl: await clipPlaybackUrl(clipPlayback, playableClipIds),
      // the clip's own still once its job has run, else the card falls back
      thumbnailUrl: await mintTimelineThumbnailUrl(clipPlayback.thumbnailKey),
    })),
  );

  return {
    clips,
    images: imagesByResultId.get(resultId) ?? [],
  };
};

/**
 * Bump only result.updatedAt. Report staleness (ReportContentSignature /
 * isReportStale) keys on updatedAt, so evidence-image changes must advance it
 * or the report will not auto-regenerate. updateResultById sets updatedAt
 * unconditionally, so an empty payload still moves the timestamp.
 */
export const touchResult = async (resultId: number, database?: DbOrTx) =>
  updateResultById(resultId, {}, database);

export const deleteResult = async (resultId: number, database?: DbOrTx) =>
  deleteResultById(resultId, database);

export const createResultImage = async (
  data: CreateResultImageInput,
  database?: DbOrTx,
) =>
  createResultImageRecord(
    {
      resultId: data.resultId,
      storageStem: data.storageStem,
      remarks: normalizeOptionalText(data.remarks),
    },
    database,
  );

export const listResultImages = async (database?: DbOrTx) =>
  listResultImageRecords(database);

export const getResultImageById = async (
  imageId: number,
  database?: DbOrTx,
) => findResultImageById(imageId, database);

export const listResultImagesByResultId = async (
  resultId: number,
  database?: DbOrTx,
) => listResultImageRecordsByResultId(resultId, database);

export const updateResultImage = async (
  imageId: number,
  data: Partial<typeof resultImage.$inferInsert>,
  database?: DbOrTx,
) => updateResultImageById(imageId, normalizeResultImageUpdate(data), database);

export const deleteResultImage = async (
  imageId: number,
  database?: DbOrTx,
) => deleteResultImageById(imageId, database);

/* =========================================================
   MGI readback (Phase 3)
   ========================================================= */

export const getResultMgiDetailByResultId = async (
  resultId: number,
  database?: DbOrTx,
): Promise<ResultMgiWithFindings | null> => {
  const resultMgi = await fetchResultMgiByResultId(resultId, database);
  if (!resultMgi) {
    return null;
  }

  const findings = await listResultMgiFindingsByResultMgiId(resultMgi.resultId, database);

  return {
    detail: {
      ...resultMgi,
      createdAt: toIsoString(resultMgi.createdAt),
      updatedAt: toIsoString(resultMgi.updatedAt),
    },
    findings: findings.map((f) => ({
      ...f,
      createdAt: toIsoString(f.createdAt),
      updatedAt: toIsoString(f.updatedAt),
    })),
  };
};

/* =========================================================
   CP readback (Phase 4)
   ========================================================= */

export const getCpDetailByResultId = async (
  resultId: number,
  database?: DbOrTx,
): Promise<CpDetail | null> => {
  const resultCp = await getResultCpByResultId(resultId, database);
  if (!resultCp) {
    return null;
  }

  return {
    ...resultCp,
    createdAt: toIsoString(resultCp.createdAt),
    updatedAt: toIsoString(resultCp.updatedAt),
  };
};

/* =========================================================
   FMD readback (Phase 5)
   ========================================================= */

export const getFmdDetailByResultId = async (
  resultId: number,
  database?: DbOrTx,
): Promise<FmdDetail | null> => {
  const resultFmd = await getResultFmdByResultId(resultId, database);
  if (!resultFmd) {
    return null;
  }

  return {
    ...resultFmd,
    createdAt: toIsoString(resultFmd.createdAt),
    updatedAt: toIsoString(resultFmd.updatedAt),
  };
};

/* =========================================================
   SCOUR readback (Phase 5)
   ========================================================= */

export const getScourDetailByResultId = async (
  resultId: number,
  database?: DbOrTx,
): Promise<ScourDetail | null> => {
  const resultScour = await getResultScourByResultId(resultId, database);
  if (!resultScour) {
    return null;
  }

  return {
    ...resultScour,
    createdAt: toIsoString(resultScour.createdAt),
    updatedAt: toIsoString(resultScour.updatedAt),
  };
};



/* =========================================================
   GVI readback (Phase 6)
   ========================================================= */

export const getGviDetailByResultId = async (
  resultId: number,
  database?: DbOrTx,
): Promise<GviDetail | null> => {
  const resultGvi = await getResultGviByResultId(resultId, database);

  if (!resultGvi) {
    return null;
  }

  // Load CP findings and the optional embedded MGI parent together.
  const [cpFindings, resultGviMgi] = await Promise.all([
    listResultGviFindingsByResultGviId(resultGvi.resultId, database),
    getResultGviMgiByResultId(resultGvi.resultId, database),
  ]);

  // Load MGI findings only when an MGI parent exists.
  const mgiFindings = resultGviMgi
    ? await listResultGviMgiFindingsByResultGviMgiId(
        resultGviMgi.resultId,
        database,
      )
    : [];

  return {
    resultId: resultGvi.resultId,
    depthEl: resultGvi.depthEl,
    condition: resultGvi.condition,
    createdAt: toIsoString(resultGvi.createdAt),
    updatedAt: toIsoString(resultGvi.updatedAt),

    cpFindings: cpFindings.map((finding) => ({
      ...finding,
      createdAt: toIsoString(finding.createdAt),
      updatedAt: toIsoString(finding.updatedAt),
    })),

    mgi: resultGviMgi
      ? {
          detail: {
            resultId: resultGviMgi.resultId,
            createdAt: toIsoString(resultGviMgi.createdAt),
            updatedAt: toIsoString(resultGviMgi.updatedAt),
          },
          findings: mgiFindings.map((finding) => ({
            ...finding,
            createdAt: toIsoString(finding.createdAt),
            updatedAt: toIsoString(finding.updatedAt),
          })),
        }
      : null,
  };
};


/* =========================================================
   BSI readback — main row plus the four missing-part lists
   ========================================================= */

export const getBsiDetailByResultId = async (
  resultId: number,
  database?: DbOrTx,
): Promise<BsiDetail | null> => {
  const resultBsi = await getResultBsiByResultId(resultId, database);
  if (!resultBsi) {
    return null;
  }

  const [clampMissingBolts, clampMissingWashers, hingeMissingBolts, hingeMissingWashers] =
    await Promise.all([
      listBsiMissingParts(resultBsiClampMissingBolt, resultId, database),
      listBsiMissingParts(resultBsiClampMissingWasher, resultId, database),
      listBsiMissingParts(resultBsiHingeMissingBolt, resultId, database),
      listBsiMissingParts(resultBsiHingeMissingWasher, resultId, database),
    ]);

  return {
    ...resultBsi,
    clampMissingBolts,
    clampMissingWashers,
    hingeMissingBolts,
    hingeMissingWashers,
    createdAt: toIsoString(resultBsi.createdAt),
    updatedAt: toIsoString(resultBsi.updatedAt),
  };
};

/* =========================================================
   CVI readback
   ========================================================= */

export const getCviDetailByResultId = async (
  resultId: number,
  database?: DbOrTx,
): Promise<CviDetail | null> => {
  const resultCvi = await getResultCviByResultId(resultId, database);

  if (!resultCvi) {
    return null;
  }

  const [positions, cpFindings] = await Promise.all([
    getResultCviPositions(resultId, database),
    listResultCviFindingsByResultId(resultId, database),
  ]);

  const members = (["chord", "brace"] as const).map((memberType) => ({
    memberType,
    positions: positions
      .filter((position) => position.memberType === memberType)
      .map(({ clockPosition, utMm, findings, sortOrder, createdAt }) => ({
        clockPosition,
        utMm,
        findings,
        sortOrder,
        createdAt: toIsoString(createdAt),
      })),
  }));

  return {
    ...resultCvi,
    members,
    cpFindings: cpFindings.map(
      ({ findingId, resultId, value, remark, sortOrder, createdAt, updatedAt }) => ({
        findingId,
        resultId,
        value,
        remark,
        sortOrder,
        createdAt: toIsoString(createdAt),
        updatedAt: toIsoString(updatedAt),
      }),
    ),
    createdAt: toIsoString(resultCvi.createdAt),
    updatedAt: toIsoString(resultCvi.updatedAt),
  };
};

/* =========================================================
   DVI readback (Phase 6)
   ========================================================= */

export const getDviDetailByResultId = async (
  resultId: number,
  database?: DbOrTx,
): Promise<DviDetail | null> => {
  const resultDvi = await getResultDviByResultId(resultId, database);
  if (!resultDvi) {
    return null;
  }

  const positions = await getResultDviPositions(
    resultId,
    database,
  );

  return {
    ...resultDvi,
    // spread keeps the row shape, the override narrows createdAt to a string
    positions: positions.map((position) => ({
      ...position,
      createdAt: toIsoString(position.createdAt),
    })),
    createdAt: toIsoString(resultDvi.createdAt),
    updatedAt: toIsoString(resultDvi.updatedAt),
  };
};


/* =========================================================
   CGB readback
   ========================================================= */

export const getCgbDetailByResultId = async (
  resultId: number,
  database?: DbOrTx,
): Promise<CgbDetail | null> => {
  const resultCgb = await getResultCgbByResultId(resultId, database);

  if (!resultCgb) {
    return null;
  }

  return {
    ...resultCgb,
    createdAt: toIsoString(resultCgb.createdAt),
    updatedAt: toIsoString(resultCgb.updatedAt),
  };
};



/* =========================================================
   RISER readback
   ========================================================= */

/* =========================================================
   Batched datasheet detail maps (ticked generation)
   ========================================================= */

// load all CP/FMD/SCOUR details for a result-id set in one query each
export const listCpDetailsByResultIds = async (
  resultIds: number[],
  database?: DbOrTx,
): Promise<Map<number, CpDetail>> => {
  const rows = await listResultCpByResultIds(resultIds, database);
  return new Map(
    [...rows.values()].map((row) => [
      row.resultId,
      {
        ...row,
        createdAt: toIsoString(row.createdAt),
        updatedAt: toIsoString(row.updatedAt),
      },
    ]),
  );
};

export const listFmdDetailsByResultIds = async (
  resultIds: number[],
  database?: DbOrTx,
): Promise<Map<number, FmdDetail>> => {
  const rows = await listResultFmdByResultIds(resultIds, database);
  return new Map(
    [...rows.values()].map((row) => [
      row.resultId,
      {
        ...row,
        createdAt: toIsoString(row.createdAt),
        updatedAt: toIsoString(row.updatedAt),
      },
    ]),
  );
};

export const listScourDetailsByResultIds = async (
  resultIds: number[],
  database?: DbOrTx,
): Promise<Map<number, ScourDetail>> => {
  const rows = await listResultScourByResultIds(resultIds, database);
  return new Map(
    [...rows.values()].map((row) => [
      row.resultId,
      {
        ...row,
        createdAt: toIsoString(row.createdAt),
        updatedAt: toIsoString(row.updatedAt),
      },
    ]),
  );
};

// GVI detail map: gvi row + cp findings, MGI omitted (unused by datasheets)
export const listGviDetailsByResultIds = async (
  resultIds: number[],
  database?: DbOrTx,
): Promise<Map<number, GviDetail>> => {
  const [gviRows, findingRows] = await Promise.all([
    listResultGviByResultIds(resultIds, database),
    listResultGviFindingsByResultGviIds(resultIds, database),
  ]);

  const details = new Map<number, GviDetail>();
  for (const gvi of gviRows.values()) {
    details.set(gvi.resultId, {
      resultId: gvi.resultId,
      depthEl: gvi.depthEl,
      condition: gvi.condition,
      createdAt: toIsoString(gvi.createdAt),
      updatedAt: toIsoString(gvi.updatedAt),
      cpFindings: (findingRows.get(gvi.resultId) ?? []).map((finding) => ({
        ...finding,
        createdAt: toIsoString(finding.createdAt),
        updatedAt: toIsoString(finding.updatedAt),
      })),
      mgi: null,
    });
  }

  return details;
};

// CVI detail map: cvi row + positions + cp findings, grouped per result
export const listCviDetailsByResultIds = async (
  resultIds: number[],
  database?: DbOrTx,
): Promise<Map<number, CviDetail>> => {
  const [cviRows, positionRows, findingRows] = await Promise.all([
    listResultCviByResultIds(resultIds, database),
    listResultCviPositionsByResultIds(resultIds, database),
    listResultCviFindingsByResultIds(resultIds, database),
  ]);

  const details = new Map<number, CviDetail>();
  for (const cvi of cviRows.values()) {
    const positions = positionRows.get(cvi.resultId) ?? [];
    const members = (['chord', 'brace'] as const).map((memberType) => ({
      memberType,
      positions: positions
        .filter((position) => position.memberType === memberType)
        .map(({ clockPosition, utMm, findings, sortOrder, createdAt }) => ({
          clockPosition,
          utMm,
          findings,
          sortOrder,
          createdAt: toIsoString(createdAt),
        })),
    }));

    details.set(cvi.resultId, {
      ...cvi,
      members,
      cpFindings: (findingRows.get(cvi.resultId) ?? []).map(
        ({ findingId, resultId, value, remark, sortOrder, createdAt, updatedAt }) => ({
          findingId,
          resultId,
          value,
          remark,
          sortOrder,
          createdAt: toIsoString(createdAt),
          updatedAt: toIsoString(updatedAt),
        }),
      ),
      createdAt: toIsoString(cvi.createdAt),
      updatedAt: toIsoString(cvi.updatedAt),
    });
  }

  return details;
};

export const getRiserDetailByResultId = async (
  resultId: number,
  database?: DbOrTx,
): Promise<RiserDetail | null> => {
  const resultRiser = await getResultRiserByResultId(resultId, database);

  if (!resultRiser) {
    return null;
  }

  return {
    ...resultRiser,
    createdAt: toIsoString(resultRiser.createdAt),
    updatedAt: toIsoString(resultRiser.updatedAt),
  };
};


/* =========================================================
   CAISSON readback
   ========================================================= */

export const getCiDetailByResultId = async (
  resultId: number,
  database?: DbOrTx,
): Promise<CiDetail | null> => {
  const resultCi = await getResultCiByResultId(resultId, database);

  if (!resultCi) {
    return null;
  }

  const [cpFindings, associatedPipes] = await Promise.all([
    listResultCiCpFindingsByResultId(resultId, database),
    listResultCiGviAssociatedPipesByResultId(resultId, database),
  ]);

  return {
    ...resultCi,
    cpFindings: cpFindings.map((finding) => ({
      findingId: finding.findingId,
      resultId: finding.resultId,
      cpMv: finding.cpMv,
      remarks: finding.remarks,
      createdAt: toIsoString(finding.createdAt),
      updatedAt: toIsoString(finding.updatedAt),
    })),
    gviAssociatedPipes: associatedPipes.map((pipe) => ({
      pipeId: pipe.pipeId,
      position: pipe.position,
    })),
    createdAt: toIsoString(resultCi.createdAt),
    updatedAt: toIsoString(resultCi.updatedAt),
  };
};


/* =========================================================
   SEABED readback
   ========================================================= */

export const getSeabedDetailByResultId = async (
  resultId: number,
  database?: DbOrTx,
): Promise<SeabedDetail | null> => {
  const resultSeabed = await getResultSeabedByResultId(
    resultId,
    database,
  );

  if (!resultSeabed) {
    return null;
  }

  const findings = await listResultSeabedFindingsByResultId(
    resultId,
    database,
  );

  return {
    resultId: resultSeabed.resultId,
    findings: findings.map((finding) => ({
      findingId: finding.findingId,
      resultId: finding.resultId,
      rangeMeters: finding.rangeMeters,
      fixes: finding.fixes,
      debris: finding.debris,
      debrisType: finding.debrisType,
      createdAt: toIsoString(finding.createdAt),
      updatedAt: toIsoString(finding.updatedAt),
    })),
    createdAt: toIsoString(resultSeabed.createdAt),
    updatedAt: toIsoString(resultSeabed.updatedAt),
  };
};


/* =========================================================
   PIPELINE readback
   ========================================================= */

export const getPipelineDetailByResultId = async (
  resultId: number,
  database?: DbOrTx,
): Promise<PiDetail | null> => {
  const resultPipeline = await getResultPipelineByResultId(
    resultId,
    database,
  );

  if (!resultPipeline) {
    return null;
  }

  const findings = await listResultPipelineFindingsByResultId(
    resultId,
    database,
  );

  return {
    resultId: resultPipeline.resultId,
    location: resultPipeline.location,
    depthEl: resultPipeline.depthEl,
    orientation: resultPipeline.orientation,
    findings: findings.map((finding) => ({
      ...finding,
      createdAt: toIsoString(finding.createdAt),
      updatedAt: toIsoString(finding.updatedAt),
    })),
    createdAt: toIsoString(resultPipeline.createdAt),
    updatedAt: toIsoString(resultPipeline.updatedAt),
  };
};


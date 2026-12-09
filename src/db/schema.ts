import { pgTable, pgEnum, foreignKey, text, numeric, integer, serial, bigint, boolean, doublePrecision, timestamp, time, uuid, date, primaryKey, index, unique, uniqueIndex, check, jsonb,} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/* =================== ENUMERATIONS =================== */

export const inspectionType = pgEnum("inspection_type", ["GVI", "CVI", "DVI", "MGI", "CP", "FMD", "SCOUR", "BSI", "CAISSON", "CGB", "RISER", "SEABED", "PIPELINE", "RA"]);

export const mgiCriteriaPreset = pgEnum("mgi_criteria_preset", [
  "project_default",
  "client_cnc",
  "manual",
]);

export const mgiGrowthType = pgEnum("mgi_growth_type", ["soft", "hard"]);

export const fmdAttempt = pgEnum("fmd_attempt", ["dry", "flooded", "na"]);

export const scourYesNo = pgEnum("scour_yes_no", ["yes", "no"]);

export const gviCondition = pgEnum("gvi_condition", ["ok", "not_ok"]);

// the two CP reading methods the GVI tool collects
export const gviCpMethod = pgEnum("gvi_cp_method", ["contact", "proximity"]);

export const cviMemberType = pgEnum("cvi_member_type", ["chord", "brace"]);

export const dviMemberType = pgEnum("dvi_member_type", ["chord", "brace"]);

export const bsiGapCondition = pgEnum("bsi_gap_condition", ["gap", "no_gap"]);

export const bsiAlignmentCondition = pgEnum("bsi_alignment_condition", ["aligned", "misaligned"]);

export const bsiMisalignedPosition = pgEnum("bsi_misaligned_position", ["top", "mid", "bottom"]);

export const cgbYesNo = pgEnum("cgb_yes_no", ["yes", "no"]);

export const riserCoatingCondition = pgEnum("riser_coating_condition", [
  "good",
  "peel-off",
]);

export const riserCoatingStatus = pgEnum("riser_coating_status", [
  "present",
  "not-present",
]);


export const ciBlockageLevel = pgEnum("ci_blockage_level", [
  "0_25",
  "25_50",
  "50_75",
  "75_100",
]);

export const piOrientation = pgEnum("pi_orientation", [
  "12_oclock",
  "1_oclock",
  "2_oclock",
  "3_oclock",
  "4_oclock",
  "5_oclock",
  "6_oclock",
  "7_oclock",
  "8_oclock",
  "9_oclock",
  "10_oclock",
  "11_oclock",
]);

export const piFindingCategory = pgEnum("pi_finding_category", [
  "damage",
  "debris",
  "riser_bend",
  "stabilization",
  "burial",
  "freespans",
  "leak_observation",
  "Crossings",
  "features",
  "anode",
]);

export const piDamageType = pgEnum("pi_damage_type", [
  "bare_metal",
  "crack",
  "groove",
  "bitumen_exposed",
  "reinforcement_bar_exposed",
  "dent",
]);

export const piDebrisType = pgEnum("pi_debris_type", [
  "hard",
  "soft",
]);

export const piRiserBendCondition = pgEnum("pi_riser_bend_condition", [
  "seabed_support",
  "stabilization",
  "in_suspension",
]);

export const piStabilizationCondition = pgEnum(
  "pi_stabilization_condition",
  ["supporting", "not_supporting"],
);

export const piCrossingType = pgEnum("pi_crossing_type", [
  "over",
  "under",
]);

export const piCrossingContact = pgEnum("pi_crossing_contact", [
  "touching",
  "not_touching",
]);

export const piFeaturesCondition = pgEnum("pi_features_condition", [
  "good",
  "bad",
  "damage",
]);

/* =========================================================
   TIMESTAMPS
========================================================= */
const createdAt = {
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
};

const updatedAt = {
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .notNull()
    .defaultNow(),
};

const archivedAt = {
  archivedAt: timestamp("archived_at", { withTimezone: true, mode: "date" }),
};

/* =========================================================
   ORGANIZATION
========================================================= */
export const organization = pgTable("organization", {
  organizationId: integer("organization_id").primaryKey().generatedByDefaultAsIdentity(),
  name: text("name").notNull().unique(),

  ...createdAt,
  ...updatedAt,
});

/* =========================================================
   PROJECT
========================================================= */
export const project = pgTable(
  "project",
  {
    projectId: integer("project_id").primaryKey().generatedByDefaultAsIdentity(),
    title: text("title").notNull(),
    description: text("description"),
    documentId: text("document_id"),

    // every project belongs to one org
    organizationId: integer("organization_id")
      .notNull()
      .references(() => organization.organizationId),

    // per-org ordinal; also keys every media object for this project
    displayNumber: integer("display_number").notNull(),

    ...createdAt,
    ...updatedAt,
    ...archivedAt,
  },
  (table) => ({
    idxProjectTitle: index("idx_project_title").on(table.title),
    // display_number is per-org; org is NOT NULL, so the index is plain
    uqProjectDisplayOrg: uniqueIndex("uq_project_display_org").on(
      table.organizationId,
      table.displayNumber
    ),
  })
);

/* =========================================================
   PLATFORM STRUCTURE (3D viewer model, one JSON blob per project)
========================================================= */
export const platformStructure = pgTable("platform_structure", {
  projectId: integer("project_id")
    .primaryKey()
    .references(() => project.projectId, { onDelete: "cascade" }),

  // whole model as authored in the 3D window; the app owns its shape
  structureData: jsonb("structure_data").$type<Record<string, unknown>>().notNull(),

  ...createdAt,
  ...updatedAt,
});

/* =========================================================
   SESSION (each session IS the master recording)
   start_epoch / end_epoch / duration_ms replace master_video.
========================================================= */
export const session = pgTable(
  "session",
  {
    sessionId: integer("session_id").primaryKey().generatedByDefaultAsIdentity(),

    projectId: integer("project_id")
      .notNull()
      .references(() => project.projectId, { onDelete: "cascade" }),

    name: text("name"),
    displayNumber: integer("display_number").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }),
    endedAt: timestamp("ended_at", { withTimezone: true, mode: "date" }),

    // master recording anchors (epoch SECONDS; bigint clears 2038)
    startEpoch: bigint("start_epoch", { mode: "number" }),
    endEpoch: bigint("end_epoch", { mode: "number" }),
    durationMs: integer("duration_ms"),
    recordingUpdatedAt: timestamp("recording_updated_at", { withTimezone: true, mode: "date" }),

    ...createdAt,
    ...updatedAt,
    ...archivedAt,
  },
  (table) => ({
    idxSessionProjectId: index("idx_session_project_id").on(table.projectId),
    uniqSessionProjectDisplay: uniqueIndex("uniq_session_project_display").on(
      table.projectId,
      table.displayNumber,
    ),
  })
);

/* =========================================================
   TASK TREE
   task_group → task_code → description → type → part_code
========================================================= */
export const taskGroup = pgTable(
  "task_group",
  {
    taskGroupId: integer("task_group_id").primaryKey().generatedByDefaultAsIdentity(),

    projectId: integer("project_id")
      .notNull()
      .references(() => project.projectId, { onDelete: "cascade" }),

    code: text("code").notNull(),

    ...createdAt,
    ...updatedAt,
    ...archivedAt,
  },
  (table) => ({
    idxTaskGroupProjectId: index("idx_task_group_project_id").on(table.projectId),
    uqTaskGroupProjectCode: uniqueIndex("uq_task_group_project_code").on(
      table.projectId,
      table.code
    ),
  })
);

export const taskCode = pgTable(
  "task_code",
  {
    taskCodeId: integer("task_code_id").primaryKey().generatedByDefaultAsIdentity(),

    taskGroupId: integer("task_group_id")
      .notNull()
      .references(() => taskGroup.taskGroupId, { onDelete: "cascade" }),

    code: text("code").notNull(),

    ...createdAt,
    ...updatedAt,
    ...archivedAt,
  },
  (table) => ({
    idxTaskCodeTaskGroupId: index("idx_task_code_task_group_id").on(table.taskGroupId),
    uqTaskCodeGroupCode: uniqueIndex("uq_task_code_group_code").on(table.taskGroupId, table.code),
  })
);

/* the UI "Description" field — the named structural component */
export const description = pgTable(
  "description",
  {
    descriptionId: integer("description_id").primaryKey().generatedByDefaultAsIdentity(),

    taskCodeId: integer("task_code_id")
      .notNull()
      .references(() => taskCode.taskCodeId, { onDelete: "cascade" }),

    label: text("label").notNull(),

    ...createdAt,
    ...updatedAt,
    ...archivedAt,
  },
  (table) => ({
    idxDescriptionTaskCodeId: index("idx_description_task_code_id").on(table.taskCodeId),
    uqDescriptionTaskCodeLabel: uniqueIndex("uq_description_task_code_label").on(
      table.taskCodeId,
      table.label
    ),
  })
);

/* component type — owned by one description, not a shared catalog */
export const type = pgTable(
  "type",
  {
    typeId: integer("type_id").primaryKey().generatedByDefaultAsIdentity(),

    descriptionId: integer("description_id")
      .notNull()
      .references(() => description.descriptionId, { onDelete: "cascade" }),

    code: text("code").notNull(),

    ...createdAt,
    ...updatedAt,
    ...archivedAt,
  },
  (table) => ({
    idxTypeDescriptionId: index("idx_type_description_id").on(table.descriptionId),
    uqTypeDescriptionCode: uniqueIndex("uq_type_description_code").on(
      table.descriptionId,
      table.code
    ),
  })
);

export const partCode = pgTable(
  "part_code",
  {
    partCodeId: integer("part_code_id").primaryKey().generatedByDefaultAsIdentity(),

    typeId: integer("type_id")
      .notNull()
      .references(() => type.typeId, { onDelete: "cascade" }),

    code: text("code").notNull(),

    ...createdAt,
    ...updatedAt,
    ...archivedAt,
  },
  (table) => ({
    idxPartCodeTypeId: index("idx_part_code_type_id").on(table.typeId),
    uqPartCodeTypeCode: uniqueIndex("uq_part_code_type_code").on(table.typeId, table.code),
  })
);

/* =========================================================
   INSPECTION FORM (versioned, per project per inspection type)
========================================================= */
export const inspectionForm = pgTable(
  "inspection_form",
  {
    inspectionFormId: integer("inspection_form_id").primaryKey().generatedByDefaultAsIdentity(),

    projectId: integer("project_id")
      .notNull()
      .references(() => project.projectId, { onDelete: "cascade" }),

    inspectionTypeCode: inspectionType("inspection_type_code").notNull(),
    version: integer("version").notNull(),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    idxInspectionFormProjectId: index("idx_inspection_form_project_id").on(table.projectId),
    uqInspectionFormProjectTypeVersion: uniqueIndex(
      "uq_inspection_form_project_type_version"
    ).on(table.projectId, table.inspectionTypeCode, table.version),
  })
);

export const inspectionFormField = pgTable(
  "inspection_form_field",
  {
    inspectionFormFieldId: integer("inspection_form_field_id")
      .primaryKey()
      .generatedByDefaultAsIdentity(),

    inspectionFormId: integer("inspection_form_id")
      .notNull()
      .references(() => inspectionForm.inspectionFormId, { onDelete: "cascade" }),

    label: text("label").notNull(),
    // integer | decimal | text | boolean
    dataType: text("data_type").notNull(),
    required: boolean("required").notNull().default(false),
    isBuiltin: boolean("is_builtin").notNull().default(false),
    displayOrder: integer("display_order").notNull().default(0),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    idxInspectionFormFieldFormId: index("idx_inspection_form_field_form_id").on(
      table.inspectionFormId
    ),
    uqInspectionFormFieldLabel: uniqueIndex("uq_inspection_form_field_label").on(
      table.inspectionFormId,
      table.label
    ),
    inspectionFormFieldDataTypeCheck: check(
      "inspection_form_field_data_type_check",
      sql`${table.dataType} IN ('integer', 'decimal', 'text', 'boolean')`,
    ),
  })
);

/* =========================================================
   PLANNED INSPECTION (preassigned task, before any session)
========================================================= */
export const plannedInspection = pgTable(
  "planned_inspection",
  {
    plannedInspectionId: integer("planned_inspection_id")
      .primaryKey()
      .generatedByDefaultAsIdentity(),

    projectId: integer("project_id")
      .notNull()
      .references(() => project.projectId, { onDelete: "cascade" }),

    // target: description XOR part_code (check below), same shape as result
    descriptionId: integer("description_id").references(() => description.descriptionId, {
      onDelete: "cascade",
    }),
    partCodeId: integer("part_code_id").references(() => partCode.partCodeId, {
      onDelete: "cascade",
    }),

    inspectionTypeCode: inspectionType("inspection_type_code").notNull(),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    idxPlannedInspectionProjectId: index("idx_planned_inspection_project_id").on(
      table.projectId
    ),
    // one planned type per target; NULLS NOT DISTINCT so the nullable half of
    // the XOR target cannot slip duplicates past the constraint
    uqPlannedInspectionTarget: unique("uq_planned_inspection_target")
      .on(
        table.projectId,
        table.descriptionId,
        table.partCodeId,
        table.inspectionTypeCode
      )
      .nullsNotDistinct(),
    plannedInspectionTargetCheck: check(
      "planned_inspection_target_check",
      sql`num_nonnulls(${table.descriptionId}, ${table.partCodeId}) = 1`,
    ),
  })
);

/* =========================================================
   RESULT (CORE FACT TABLE)
========================================================= */
// result-level classification, chosen by the operator at submit
export const resultClass = pgEnum("result_class", ["normal", "anomaly"]);

export const result = pgTable(
  "result",
  {
    resultId: integer("result_id").primaryKey().generatedByDefaultAsIdentity(),

    inspectionTypeCode: inspectionType("inspection_type_code").notNull(),

    projectId: integer("project_id").notNull(),
    // null on RA rows only; a restricted-access mark has no session
    sessionId: integer("session_id"),

    // mirrors type = 'RA' for the unique indexes below: a partial index
    // predicate cannot use an enum value added in the same migration txn
    isRa: boolean("is_ra").notNull().default(false),

    // normal | anomaly, chosen at submit. Legacy rows and RA rows stay normal.
    resultClass: resultClass("result_class").notNull().default("normal"),

    // target: description XOR part_code (check below)
    descriptionId: integer("description_id").references(() => description.descriptionId, {
      onDelete: "cascade",
    }),
    partCodeId: integer("part_code_id").references(() => partCode.partCodeId, {
      onDelete: "cascade",
    }),

    // master timeline anchors for playback layer markers
    masterStartMs: bigint("master_start_ms", { mode: "number" }),
    masterEndMs: bigint("master_end_ms", { mode: "number" }),

    // runtime stack layer 1-2; null on legacy rows
    layer: integer("layer"),

    // custom form values keyed by inspection_form_field id
    customValues: jsonb("custom_values"),

    // the stop payload exactly as the app sent it; null until stopped. Prefill
    // for Continue reads this back, so no per-type reverse mapper is needed.
    submittedPayload: jsonb("submitted_payload"),

    // form version pinned at start; completed results keep their version
    inspectionFormId: integer("inspection_form_id").references(
      () => inspectionForm.inspectionFormId,
      { onDelete: "cascade" }
    ),

    // per-session ordinal, assigned max+1 at creation; null on uploaded
    // results — they sit outside session numbering
    displayNumber: integer("display_number"),

    // true until the admin submits an uploaded result: drafts stay hidden
    // from every read surface until then
    isDraft: boolean("is_draft").notNull().default(false),

    remarks: text("remarks"),

    ...createdAt,
    ...updatedAt,
    ...archivedAt,
  },
  (table) => ({
    idxResultProjectId: index("idx_result_project_id").on(table.projectId),
    idxResultSessionId: index("idx_result_session_id").on(table.sessionId),
    idxResultDescriptionId: index("idx_result_description_id").on(table.descriptionId),
    idxResultPartCodeId: index("idx_result_part_code_id").on(table.partCodeId),
    idxResultSessionLayer: index("idx_result_session_layer").on(table.sessionId, table.layer),
    idxResultInspectionTypeCode: index("idx_result_inspection_type_code").on(
      table.inspectionTypeCode
    ),
    // the anomaly report filters exactly this pair
    idxResultProjectClass: index("idx_result_project_class").on(
      table.projectId,
      table.resultClass
    ),
    resultTargetCheck: check(
      "result_target_check",
      sql`num_nonnulls(${table.descriptionId}, ${table.partCodeId}) = 1`,
    ),
    resultLayerCheck: check(
      "result_layer_check",
      sql`${table.layer} IS NULL OR ${table.layer} BETWEEN 1 AND 2`,
    ),
    uqResultSessionDisplay: uniqueIndex("uq_result_session_display").on(
      table.sessionId,
      table.displayNumber
    ),
    // one RA row per target, split by target kind: the XOR check makes exactly
    // one branch reachable per row, so plain NULL semantics stay correct
    uqResultRaDescription: uniqueIndex("uq_result_ra_description")
      .on(table.projectId, table.descriptionId)
      .where(sql`${table.isRa} AND ${table.descriptionId} IS NOT NULL`),
    uqResultRaPartCode: uniqueIndex("uq_result_ra_part_code")
      .on(table.projectId, table.partCodeId)
      .where(sql`${table.isRa} AND ${table.partCodeId} IS NOT NULL`),
  })
);

/* =========================================================
   TYPED DETAIL TABLES (Class Table Inheritance)
========================================================= */

/* MGI — Marine Growth Inspection */
export const resultMgi = pgTable(
  "result_mgi",
  {
    resultId: integer("result_id")
      .primaryKey()
      .references(() => result.resultId, { onDelete: "cascade" }),

    noMgObserved: integer("no_mg_observed").notNull().default(0),
    criteriaPreset: mgiCriteriaPreset("criteria_preset"),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    resultMgiNoMgObservedCheck: check(
      "result_mgi_no_mg_observed_check",
      sql`${table.noMgObserved} IN (0, 1)`,
    ),
  })
);

export const resultMgiFinding = pgTable(
  "result_mgi_finding",
  {
    findingId: integer("finding_id").primaryKey().generatedByDefaultAsIdentity(),

    resultMgiId: integer("result_mgi_id")
      .notNull()
      .references(() => resultMgi.resultId, { onDelete: "cascade" }),

    growthType: mgiGrowthType("growth_type"),
    species: text("species").notNull(),
    speciesOtherText: text("species_other_text"),
    coveragePercent: integer("coverage_percent"),
    thicknessMm: integer("thickness_mm"),
    remarks: text("remarks"),
    sortOrder: integer("sort_order").notNull().default(0),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    idxResultMgiFindingMgi: index("idx_result_mgi_finding_mgi").on(table.resultMgiId),
  })
);

/* CP — Cathodic Protection */
export const resultCp = pgTable("result_cp", {
  resultId: integer("result_id")
    .primaryKey()
    .references(() => result.resultId, { onDelete: "cascade" }),
  anodeType: text("anodeType"),
  voltageMv: integer("voltage_mv"),
  depletion: text("depletion"),
  anodeWidth: integer("anodeWidth"),
  anodeHeight: integer("anodeHeight"),
  anodeLength: integer("anodeLength"),
  widestPit: integer("widestPit"),
  deepestPit: integer("deepestPit"),

  ...createdAt,
  ...updatedAt,
});

/* FMD — Flooded Member Detection */
export const resultFmd = pgTable(
  "result_fmd",
  {
    resultId: integer("result_id")
      .primaryKey()
      .references(() => result.resultId, { onDelete: "cascade" }),
    depthEl: doublePrecision("depth_el"),
    initialAttempt: fmdAttempt("initialAttempt").notNull(),
    additionalAttempt1: fmdAttempt("additionalAttempt1").notNull(),
    additionalAttempt2: fmdAttempt("additionalAttempt2").notNull(),
    additionalAttempt3: fmdAttempt("additionalAttempt3").notNull(),

    ...createdAt,
    ...updatedAt,
  }
);

/* SCOUR */
export const resultScour = pgTable(
  "result_scour",
  {
    resultId: integer("result_id")
      .primaryKey()
      .references(() => result.resultId, { onDelete: "cascade" }),
    locationLeg1: text("location_leg1").notNull(),
    locationLeg2: text("location_leg2").notNull(),
    dimA: doublePrecision("dim_a"),
    dimB: doublePrecision("dim_b"),
    dimC: doublePrecision("dim_c"),
    expLeg1: scourYesNo("exp_leg1").notNull().default("no"),
    expLeg2: scourYesNo("exp_leg2").notNull().default("no"),
    heightExpLeg1: doublePrecision("height_exp_leg1"),
    heightExpLeg2: doublePrecision("height_exp_leg2"),

    ...createdAt,
    ...updatedAt,
  }
);


/* GVI — General Visual Inspection */
export const resultGvi = pgTable(
  "result_gvi",
  {
    resultId: integer("result_id")
      .primaryKey()
      .references(() => result.resultId, { onDelete: "cascade" }),

    // depth is the only sheet field the GVI parent keeps; readings live on
    // the findings
    depthEl: doublePrecision("depth_el"),

    condition: gviCondition("condition").notNull(),

    ...createdAt,
    ...updatedAt,
  }
);

/* GVI — CP Findings */
export const resultGviFinding = pgTable(
  "result_gvi_finding",
  {
    findingId: integer("finding_id")
      .primaryKey()
      .generatedByDefaultAsIdentity(),

    resultGviId: integer("result_gvi_id")
      .notNull()
      .references(() => resultGvi.resultId, { onDelete: "cascade" }),

    value: doublePrecision("value"),
    remark: text("remark"),
    // which probe took the reading; null on rows saved before the method
    cpMethod: gviCpMethod("cp_method"),
    sortOrder: integer("sort_order").notNull().default(0),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    idxResultGviFindingGvi: index("idx_result_gvi_finding_gvi").on(
      table.resultGviId
    ),
  })
);



/* GVI — Marine Growth Inspection */
export const resultGviMgi = pgTable(
  "result_gvi_mgi",
  {
    resultId: integer("result_id")
      .primaryKey()
      .references(() => resultGvi.resultId, { onDelete: "cascade" }),

    ...createdAt,
    ...updatedAt,
  }
);



/* GVI — Marine Growth Findings */
export const resultGviMgiFinding = pgTable(
  "result_gvi_mgi_finding",
  {
    findingId: integer("finding_id")
      .primaryKey()
      .generatedByDefaultAsIdentity(),

    resultGviMgiId: integer("result_gvi_mgi_id")
      .notNull()
      .references(() => resultGviMgi.resultId, { onDelete: "cascade" }),

    depth: doublePrecision("depth"),
    softCoveragePercent: integer("soft_coverage_percent"),
    hardCoveragePercent: integer("hard_coverage_percent"),
    remarks: text("remarks"),
    sortOrder: integer("sort_order").notNull().default(0),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    idxResultGviMgiFindingMgi: index(
      "idx_result_gvi_mgi_finding_mgi"
    ).on(table.resultGviMgiId),
  })
);




/* CVI — Close Visual Inspection */
export const resultCvi = pgTable("result_cvi", {
  resultId: integer("result_id")
    .primaryKey()
    .references(() => result.resultId, { onDelete: "cascade" }),

  datumReference: text("datum_reference"),

  // design wall for this UT reading; the UT sheet's NOMINAL WALL column
  nominalWallMm: doublePrecision("nominal_wall_mm"),

  ...createdAt,
  ...updatedAt,
});

export const resultCviPosition = pgTable(
  "result_cvi_position",
  {
    positionId: integer("position_id")
      .primaryKey()
      .generatedByDefaultAsIdentity(),

    resultId: integer("result_id")
      .notNull()
      .references(() => resultCvi.resultId, { onDelete: "cascade" }),

    memberType: cviMemberType("member_type").notNull(),
    clockPosition: text("clock_position").notNull(),
    utMm: doublePrecision("ut_mm"),
    findings: text("findings"),
    sortOrder: integer("sort_order").notNull(),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    idxResultCviPositionResultId: index(
      "idx_result_cvi_position_result_id"
    ).on(table.resultId),
  })
);

export const resultCviFinding = pgTable(
  "result_cvi_finding",
  {
    findingId: integer("finding_id")
      .primaryKey()
      .generatedByDefaultAsIdentity(),

    resultId: integer("result_id")
      .notNull()
      .references(() => resultCvi.resultId, { onDelete: "cascade" }),

    value: doublePrecision("value"),
    remark: text("remark"),
    sortOrder: integer("sort_order").notNull(),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    idxResultCviFindingResultId: index(
      "idx_result_cvi_finding_result_id"
    ).on(table.resultId),
  })
);


/* DVI — Detailed Visual Inspection */
export const resultDvi = pgTable(
  "result_dvi",
  {
    resultId: integer("result_id")
      .primaryKey()
      .references(() => result.resultId, { onDelete: "cascade" }),
    datumReference: text("datum_reference"),
    memberType: cviMemberType("member_type").notNull(),
    cpPotentialMv: integer("cp_potential_mv"),

    ...createdAt,
    ...updatedAt,
  }
);

export const resultDviPosition = pgTable(
  "result_dvi_position",
  {
    positionId: integer("position_id").primaryKey().generatedByDefaultAsIdentity(),

    resultId: integer("result_id")
      .notNull()
      .references(() => resultDvi.resultId, { onDelete: "cascade" }),

    clockPosition: text("clock_position").notNull(),
    utMm: doublePrecision("ut_mm"),
    findings: text("findings"),
    sortOrder: integer("sort_order").notNull(),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    idxResultDviPositionResultId: index("idx_result_dvi_position_result_id").on(table.resultId),
  })
);




/* BSI — Bolted Support Inspection */
export const resultBsi = pgTable("result_bsi", {
  resultId: integer("result_id")
    .primaryKey()
    .references(() => result.resultId, { onDelete: "cascade" }),

  clampType: text("clamp_type"),
  depthEl: doublePrecision("depth_el"),

  clampBoltNutQuantity: integer("clamp_bolt_nut_quantity"),

  outboardClampCP: doublePrecision("outboard_clamp_cp"),
  cpAnomalyRecommendation: text("cp_anomaly_recommendation"),

  hingePin: boolean("hinge_pin"),
  hingeBoltNutQuantity: integer("hinge_bolt_nut_quantity"),

  liners: boolean("liners"),

  inboardGapCondition: bsiGapCondition("inboard_gap_condition").notNull(),
  inboardEstimateGap: doublePrecision("inboard_estimate_gap"),
  inboardAlignmentCondition: bsiAlignmentCondition("inboard_alignment_condition").notNull(),
  inboardMisalignedPosition: bsiMisalignedPosition("inboard_misaligned_position"),
  inboardAnomalyRecommendation: text("inboard_anomaly_recommendation"),

  outboardGapCondition: bsiGapCondition("outboard_gap_condition").notNull(),
  outboardEstimateGap: doublePrecision("outboard_estimate_gap"),
  outboardAlignmentCondition: bsiAlignmentCondition("outboard_alignment_condition").notNull(),
  outboardMisalignedPosition: bsiMisalignedPosition("outboard_misaligned_position"),
  outboardAnomalyRecommendation: text("outboard_anomaly_recommendation"),

  ...createdAt,
  ...updatedAt,
});

// missing-part lists: one row per missing bolt/washer clock position
export const resultBsiClampMissingBolt = pgTable(
  "result_bsi_clamp_missing_bolt",
  {
    missingBoltId: integer("missing_bolt_id").primaryKey().generatedByDefaultAsIdentity(),
    resultId: integer("result_id")
      .notNull()
      .references(() => resultBsi.resultId, { onDelete: "cascade" }),
    position: text("position").notNull(),
    sortOrder: integer("sort_order").notNull(),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    idxResultBsiClampMissingBoltResultId: index("idx_result_bsi_clamp_missing_bolt_result_id").on(
      table.resultId,
    ),
  }),
);

export const resultBsiClampMissingWasher = pgTable(
  "result_bsi_clamp_missing_washer",
  {
    missingWasherId: integer("missing_washer_id").primaryKey().generatedByDefaultAsIdentity(),
    resultId: integer("result_id")
      .notNull()
      .references(() => resultBsi.resultId, { onDelete: "cascade" }),
    position: text("position").notNull(),
    sortOrder: integer("sort_order").notNull(),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    idxResultBsiClampMissingWasherResultId: index(
      "idx_result_bsi_clamp_missing_washer_result_id",
    ).on(table.resultId),
  }),
);

export const resultBsiHingeMissingBolt = pgTable(
  "result_bsi_hinge_missing_bolt",
  {
    missingBoltId: integer("missing_bolt_id").primaryKey().generatedByDefaultAsIdentity(),
    resultId: integer("result_id")
      .notNull()
      .references(() => resultBsi.resultId, { onDelete: "cascade" }),
    position: text("position").notNull(),
    sortOrder: integer("sort_order").notNull(),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    idxResultBsiHingeMissingBoltResultId: index("idx_result_bsi_hinge_missing_bolt_result_id").on(
      table.resultId,
    ),
  }),
);

export const resultBsiHingeMissingWasher = pgTable(
  "result_bsi_hinge_missing_washer",
  {
    missingWasherId: integer("missing_washer_id").primaryKey().generatedByDefaultAsIdentity(),
    resultId: integer("result_id")
      .notNull()
      .references(() => resultBsi.resultId, { onDelete: "cascade" }),
    position: text("position").notNull(),
    sortOrder: integer("sort_order").notNull(),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    idxResultBsiHingeMissingWasherResultId: index(
      "idx_result_bsi_hinge_missing_washer_result_id",
    ).on(table.resultId),
  }),
);


/* CGB — Conductor Guide Bucket */
export const resultCgb = pgTable("result_cgb", {
  resultId: integer("result_id")
    .primaryKey()
    .references(() => result.resultId, { onDelete: "cascade" }),

  movement: cgbYesNo("movement"),
  remark: text("remark"),
  debris: cgbYesNo("debris"),
  debrisType: text("debris_type"),

  ...createdAt,
  ...updatedAt,
});


/* RISER — Riser Inspection */
export const resultRiser = pgTable("result_riser", {
  resultId: integer("result_id")
    .primaryKey()
    .references(() => result.resultId, { onDelete: "cascade" }),

  touchdownDistanceFromRiserBend: numeric(
    "touchdown_distance_from_riser_bend",
  ),

  riserBendDistanceToMudbraceMember: numeric(
    "riser_bend_distance_to_mudbrace_member",
  ),

  riserBendHeightToSeabed: numeric(
    "riser_bend_height_to_seabed",
  ),

  coatingStatus: riserCoatingStatus("coating_status"),
  coatingCondition: riserCoatingCondition("coating_condition"),

  kneeBrace: cgbYesNo("knee_brace"),

  debris: cgbYesNo("debris"),
  debrisType: text("debris_type").notNull(),

  anomaly: cgbYesNo("anomaly"),
  recommendation: text("recommendation").notNull(),

  restrictedAccess: cgbYesNo("restricted_access"),

  ...createdAt,
  ...updatedAt,
});



/* CI — Caisson Inspection */
export const resultCi = pgTable("result_ci", {
  resultId: integer("result_id")
    .primaryKey()
    .references(() => result.resultId, { onDelete: "cascade" }),

  visualDamage: boolean("visual_damage"),
  visualDamageRecommendation: text("visual_damage_recommendation").notNull(),

  debrisPresent: boolean("debris_present"),
  debrisRecommendation: text("debris_recommendation").notNull(),

  gratingPresent: boolean("grating_present"),
  gratingBlockage: ciBlockageLevel("grating_blockage"),
  gratingAnomalyRecommendation: text("grating_anomaly_recommendation").notNull(),

  // the CAISSON tool has a recommendation beside its associated-pipe list
  associatedPipesRecommendation: text("associated_pipes_recommendation").notNull().default(""),

  ...createdAt,
  ...updatedAt,
});

/* CAISSON — GVI-associated pipe positions */
export const resultCiGviAssociatedPipe = pgTable("result_ci_gvi_associated_pipe", {
  pipeId: serial("pipe_id").primaryKey(),

  resultId: integer("result_id")
    .notNull()
    .references(() => resultCi.resultId, { onDelete: "cascade" }),

  position: text("position").notNull(),

  ...createdAt,
  ...updatedAt,
});


/* CI — Caisson CP Findings */
export const resultCiCpFinding = pgTable("result_ci_cp_finding", {
  findingId: serial("finding_id").primaryKey(),

  resultId: integer("result_id")
    .notNull()
    .references(() => resultCi.resultId, { onDelete: "cascade" }),

  cpMv: numeric("cp_mv"),
  remarks: text("remarks").notNull(),

  ...createdAt,
  ...updatedAt,
});


/* SEABED — Seabed Debris Survey */
export const resultSeabed = pgTable("result_seabed", {
  resultId: integer("result_id")
    .primaryKey()
    .references(() => result.resultId, { onDelete: "cascade" }),

  ...createdAt,
  ...updatedAt,
});


/* SEABED — Individual Findings */
export const resultSeabedFinding = pgTable("result_seabed_finding", {
  findingId: serial("finding_id").primaryKey(),

  resultId: integer("result_id")
    .notNull()
    .references(() => resultSeabed.resultId, { onDelete: "cascade" }),

  rangeMeters: numeric("range_meters"),
  fixes: text("fixes").notNull(),

  debris: cgbYesNo("debris"),
  debrisType: text("debris_type").notNull(),

  ...createdAt,
  ...updatedAt,
});



/* =========================================================
   PIPELINE — Pipeline Inspection
   ========================================================= */

export const resultPipeline = pgTable("result_pipeline", {
  resultId: integer("result_id")
    .primaryKey()
    .references(() => result.resultId, { onDelete: "cascade" }),

  location: text("location").notNull(),
  depthEl: numeric("depth_el"),
  orientation: piOrientation("orientation"),

  ...createdAt,
  ...updatedAt,
});

/* =========================================================
   PIPELINE — Individual Findings
   ========================================================= */

export const resultPipelineFinding = pgTable("result_pipeline_finding", {
  findingId: serial("finding_id").primaryKey(),

  resultId: integer("result_id")
    .notNull()
    .references(() => resultPipeline.resultId, { onDelete: "cascade" }),

  category: piFindingCategory("category").notNull(),

  damageDimensions: text("damage_dimensions").notNull(),
  damageType: piDamageType("damage_type"),

  debrisType: piDebrisType("debris_type"),
  debrisDescription: text("debris_description").notNull(),

  riserBendCondition: piRiserBendCondition("riser_bend_condition"),

  stabilizationType: text("stabilization_type").notNull(),
  stabilizationCondition: piStabilizationCondition("stabilization_condition"),

  burialStart: text("burial_start").notNull(),
  burialEnd: text("burial_end").notNull(),

  freespansStart: text("freespans_start").notNull(),
  freespansEnd: text("freespans_end").notNull(),
  freespansLength: text("freespans_length").notNull(),
  freespansHeight: text("freespans_height").notNull(),

  leakType: text("leak_type").notNull(),
  leakDescription: text("leak_description").notNull(),

  crossingType: piCrossingType("crossing_type"),
  crossingContact: piCrossingContact("crossing_contact"),
  crossingGapDistance: text("crossing_gap_distance").notNull(),
  crossingDamageMovement: text("crossing_damage_movement").notNull(),

  featuresType: text("features_type").notNull(),
  featuresCondition: piFeaturesCondition("features_condition"),

  // anode: default '' backfills rows created before this category existed
  anodeCpValue: text("anode_cp_value").notNull().default(""),
  anodeDepletion: text("anode_depletion").notNull().default(""),
  anodeKp: text("anode_kp").notNull().default(""),

  remarks: text("remarks").notNull(),

  ...createdAt,
  ...updatedAt,
});

/* =========================================================
   TIMELINE THUMBNAIL (filmstrip for the session master)
========================================================= */
export const timelineThumbnail = pgTable(
  "timeline_thumbnail",
  {
    thumbnailId: integer("thumbnail_id").primaryKey().generatedByDefaultAsIdentity(),

    // points at session now that master_video is merged in
    sessionId: integer("session_id")
      .notNull()
      .references(() => session.sessionId, { onDelete: "cascade" }),

    timestampMs: integer("timestamp_ms").notNull(),
    storageStem: text("storage_stem").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    sizeBytes: integer("size_bytes").notNull(),

    ...createdAt,
  },
  (table) => ({
    idxTimelineThumbnailSessionTs: index("idx_timeline_thumbnail_session_ts").on(
      table.sessionId,
      table.timestampMs,
    ),
  })
);

/* =========================================================
   VIDEO CLIP (one per capture admission — a result may hold several)
========================================================= */
// where the bytes come from: live capture vs an admin whole-file upload
export const videoClipSource = pgEnum("video_clip_source", ["live", "uploaded"]);

// an uploaded clip is pending until its multipart upload finalizes
export const videoClipUploadStatus = pgEnum("video_clip_upload_status", [
  "pending",
  "ready",
  "failed",
]);

export const videoClip = pgTable(
  "video_clip",
  {
    clipId: integer("clip_id").primaryKey().generatedByDefaultAsIdentity(),

    resultId: integer("result_id")
      .notNull()
      .references(() => result.resultId, { onDelete: "cascade" }),

    sourceKind: videoClipSource("source_kind").notNull().default("live"),

    // cascade: a project teardown drops the session, so its clips follow.
    // Null on uploaded clips: they belong to the result, not a recording.
    sessionId: integer("session_id").references(() => session.sessionId, {
      onDelete: "cascade",
    }),

    // uploaded clips only: stem plus the facts the playback path needs
    storageStem: text("storage_stem"),
    contentType: text("content_type"),
    fileSizeBytes: bigint("file_size_bytes", { mode: "number" }),
    // original name as picked, kept for downloads and player labels
    originalFileName: text("original_file_name"),
    // ffprobe verdict: can Chromium's <video> decode this file
    browserPlayable: boolean("browser_playable"),
    // live clips are ready at insert; an upload waits for finalize
    uploadStatus: videoClipUploadStatus("upload_status").notNull().default("ready"),
    multipartUploadId: text("multipart_upload_id"),

    startOffsetMs: integer("start_offset_ms").notNull(),
    endOffsetMs: integer("end_offset_ms"),
    thumbnailKey: text("thumbnail_key"),
    lastUpdatedAt: timestamp("last_updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    idxVideoClipResultId: index("idx_video_clip_result_id").on(table.resultId),
    idxVideoClipSessionId: index("idx_video_clip_session_id").on(table.sessionId),
    // session XOR storage: live rows stream from a session, uploads from a key
    videoClipSessionCheck: check(
      "video_clip_session_check",
      sql`(${table.sourceKind} = 'live' AND ${table.sessionId} IS NOT NULL)
       OR (${table.sourceKind} = 'uploaded' AND ${table.sessionId} IS NULL)`,
    ),
    // cleanup sweep scans only rows that are still uploading
    idxVideoClipPendingCleanup: index("idx_video_clip_pending_cleanup")
      .on(table.uploadStatus, table.lastUpdatedAt)
      .where(sql`${table.uploadStatus} = 'pending'`),
  })
);

/* =========================================================
   CLIP EVENT MARKER (unlabelled point on one clip timeline)
========================================================= */
export const clipEventMarker = pgTable(
  "clip_event_marker",
  {
    markerId: integer("marker_id").primaryKey().generatedByDefaultAsIdentity(),

    clipId: integer("clip_id")
      .notNull()
      .references(() => videoClip.clipId, { onDelete: "cascade" }),

    positionMs: integer("position_ms").notNull(),
  },
  (table) => ({
    idxClipEventMarkerClipPosition: index("idx_clip_event_marker_clip_position").on(
      table.clipId,
      table.positionMs,
      table.markerId
    ),
    clipEventMarkerPositionCheck: check(
      "clip_event_marker_position_check",
      sql`${table.positionMs} >= 0`
    ),
  })
);

/* =========================================================
   RESULT IMAGE
========================================================= */
export const resultImageStatus = pgEnum("result_image_status", [
  "pending",
  "ready",
  "rejected",
]);

export const resultImage = pgTable(
  "result_image",
  {
    imageId: integer("image_id").primaryKey().generatedByDefaultAsIdentity(),

    resultId: integer("result_id")
      .notNull()
      .references(() => result.resultId, { onDelete: "cascade" }),

    storageStem: text("storage_stem").notNull(),
    contentType: text("content_type").notNull().default("image/png"),
    hasAnnotated: boolean("has_annotated").notNull().default(false),
    // operator snapshots are ready at insert; admin uploads wait for finalize
    status: resultImageStatus("status").notNull().default("ready"),
    remarks: text("remarks"),
    lastUpdatedAt: timestamp("last_updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    idxResultImageResultId: index("idx_result_image_result_id").on(table.resultId),
    // cleanup sweep scans only rows that are still uploading
    idxResultImagePendingCleanup: index("idx_result_image_pending_cleanup")
      .on(table.status, table.lastUpdatedAt)
      .where(sql`${table.status} = 'pending'`),
  })
);

/* =========================================================
   RECORDING INGEST (direct protocol)
   One row per capture attempt (session master or inspection clip).
   kind drives the XOR: master points at session, clip at video_clip.
========================================================= */
export const recordingIngestKind = pgEnum("recording_ingest_kind", ["master", "clip"]);

export const recordingIngest = pgTable(
  "recording_ingest",
  {
    ingestId: integer("ingest_id").primaryKey().generatedByDefaultAsIdentity(),
    kind: recordingIngestKind("kind").notNull(),

    // exactly one target (check below); cascade so ingest dies with its domain row
    sessionId: integer("session_id").references(() => session.sessionId, {
      onDelete: "cascade",
    }),
    clipId: integer("clip_id").references(() => videoClip.clipId, { onDelete: "cascade" }),

    ticketHash: text("ticket_hash").notNull(),
    keyDate: date("key_date", { mode: "string" }).notNull(),
    keyPrefix: text("key_prefix").notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    lastSegmentAt: timestamp("last_segment_at", { withTimezone: true, mode: "date" }),
    // lease renewal from a live capture: a paused master or clip stores no
    // segments, so the sweep reads this instead of calling it abandoned
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true, mode: "date" }),
    closedAt: timestamp("closed_at", { withTimezone: true, mode: "date" }),
    contiguousSequence: integer("contiguous_sequence").notNull().default(-1),
    finalSequence: integer("final_sequence"),
    durationMs: integer("duration_ms"),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    recordingIngestKindTargetCheck: check(
      "recording_ingest_kind_target_check",
      sql`(${table.kind} = 'master' AND ${table.sessionId} IS NOT NULL AND ${table.clipId} IS NULL)
       OR (${table.kind} = 'clip' AND ${table.clipId} IS NOT NULL AND ${table.sessionId} IS NULL)`,
    ),
    // one open ingest per clip
    uqRecordingIngestOpenClip: uniqueIndex("uq_recording_ingest_open_clip")
      .on(table.clipId)
      .where(sql`${table.closedAt} IS NULL AND ${table.kind} = 'clip'`),
    // one open ingest per session master
    uqRecordingIngestOpenSession: uniqueIndex("uq_recording_ingest_open_session")
      .on(table.sessionId)
      .where(sql`${table.closedAt} IS NULL AND ${table.kind} = 'master'`),
    idxRecordingIngestOpen: index("idx_recording_ingest_open").on(table.closedAt),
  })
);

/* =========================================================
   RECORDING INGEST SEGMENT
========================================================= */
export const recordingIngestSegment = pgTable(
  "recording_ingest_segment",
  {
    ingestId: integer("ingest_id")
      .notNull()
      .references(() => recordingIngest.ingestId, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    checksumSha256: text("checksum_sha256").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    durationMs: integer("duration_ms").notNull(),
    discontinuity: boolean("discontinuity").notNull().default(false),
    objectKey: text("object_key").notNull(),
    storedAt: timestamp("stored_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),

    ...createdAt,
  },
  (table) => ({
    recordingIngestSegmentPk: primaryKey({ columns: [table.ingestId, table.sequence] }),
  })
);

/* =========================================================
   REPORT (one generated docx per row)
   The row names a document the browser opens and edits. The bytes live in
   BUCKET_MEDIA; the row carries the key so a later key scheme keeps old rows
   readable. status flips generating > ready, or > error with the reason.
========================================================= */
export const reportStatus = pgEnum("report_status", ["generating", "ready", "error"]);
// all results, or anomaly-class results only
export const reportScope = pgEnum("report_scope", ["all", "anomaly"]);

export const report = pgTable(
  "report",
  {
    // uuid, not a serial: this id travels in a browser URL
    reportId: uuid("report_id").primaryKey().defaultRandom(),

    projectId: integer("project_id")
      .notNull()
      .references(() => project.projectId, { onDelete: "cascade" }),

    // org scoping is a hard requirement; the seeded default org fills this
    // until the report routes take the caller's org
    organizationId: integer("organization_id")
      .notNull()
      .references(() => organization.organizationId),

    name: text("name").notNull(),
    minioKey: text("minio_key").notNull(),
    status: reportStatus("status").notNull().default("generating"),
    // Frozen on the row: a refresh re-renders the scope the document was
    // generated with, never a different one.
    scope: reportScope("scope").notNull().default("all"),
    errorDetail: text("error_detail"),

    // Bumped on every write of the stored document. The editor sends the
    // version it loaded, so a second tab or a refresh cannot be undone
    // silently by a stale save.
    version: integer("version").notNull().default(1),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    // every read is one project's list, newest first
    idxReportProjectCreated: index("idx_report_project_created").on(
      table.organizationId,
      table.projectId,
      table.createdAt,
    ),
  })
);

/* =================== DATASHEET REPORTS =================== */

// One datasheet per inspection kind. CP_MEMBER renders GVI results; UT renders
// the CVI clock readings.
export const datasheetKind = pgEnum("datasheet_kind", [
  "GVI",
  "CP_ANODE",
  "CP_MEMBER",
  "FMD",
  "SCOUR",
  "DVI",
  "UT",
]);

export const datasheetStatus = pgEnum("datasheet_status", ["generating", "ready", "error"]);

export const datasheetReport = pgTable(
  "datasheet_report",
  {
    // uuid, not a serial: this id travels in a browser URL
    datasheetId: uuid("datasheet_id").primaryKey().defaultRandom(),

    projectId: integer("project_id")
      .notNull()
      .references(() => project.projectId, { onDelete: "cascade" }),

    organizationId: integer("organization_id")
      .notNull()
      .references(() => organization.organizationId),

    kind: datasheetKind("kind").notNull(),
    name: text("name").notNull(),

    // The ticked targets, frozen: a retry renders the same selection, never
    // whatever happens to be ticked when the user clicks again.
    targets: jsonb("targets").$type<string[]>().notNull(),

    status: datasheetStatus("status").notNull().default("generating"),
    errorDetail: text("error_detail"),

    docxKey: text("docx_key").notNull(),
    // set once the PDF lands; a failed conversion leaves it null
    pdfKey: text("pdf_key"),
    // why the PDF is missing, when the docx still rendered
    pdfError: text("pdf_error"),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    // every read is one project's list, newest first
    idxDatasheetProjectCreated: index("idx_datasheet_project_created").on(
      table.organizationId,
      table.projectId,
      table.createdAt,
    ),
  })
);

/* =========================================================
   EXCEL EXPORT (durable job)
========================================================= */
// queued > running > ready | ready_with_errors | failed | cancelled | expired
// cancelling is a running job asked to stop; it ends cancelled
export const excelExportStatus = pgEnum("excel_export_status", [
  "queued",
  "running",
  "cancelling",
  "cancelled",
  "ready",
  "ready_with_errors",
  "failed",
  "expired",
]);

export const excelExportMedia = pgEnum("excel_export_media", ["raw", "images", "clips"]);

// two worker lanes: a clip merge never holds up a workbook-only export
export const excelExportLane = pgEnum("excel_export_lane", ["light", "clips"]);

export const excelExport = pgTable(
  "excel_export",
  {
    // uuid, not a serial: this id travels in a browser URL
    id: uuid("id").primaryKey().defaultRandom(),

    organizationId: integer("organization_id")
      .notNull()
      .references(() => organization.organizationId),
    projectId: integer("project_id")
      .notNull()
      .references(() => project.projectId, { onDelete: "cascade" }),

    // better-auth user id; every read is owner-scoped after the org check
    ownerUserId: text("owner_user_id").notNull(),

    // the request, frozen: a retry exports the same selection
    types: jsonb("types").$type<string[]>().notNull(),
    targets: jsonb("targets").$type<string[]>().notNull(),
    media: excelExportMedia("media").notNull(),
    lane: excelExportLane("lane").notNull(),

    // the user's label for the export: names the folder and the bell card
    name: text("name").notNull().default(""),

    status: excelExportStatus("status").notNull().default("queued"),
    phase: text("phase").notNull().default(""),
    itemsTotal: integer("items_total").notNull().default(0),
    itemsDone: integer("items_done").notNull().default(0),
    bytesWritten: bigint("bytes_written", { mode: "number" }).notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    errors: jsonb("errors").$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),

    // set at claim, before the upload starts, so an abort can remove it
    packageKey: text("package_key"),
    packageSize: bigint("package_size", { mode: "number" }),

    // projectId + media + sorted types + sorted targets, so a repeat dedupes
    requestHash: text("request_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    // the export list: one owner's rows, newest first
    idxExcelExportOwnerCreated: index("idx_excel_export_owner_created").on(
      table.organizationId,
      table.ownerUserId,
      table.createdAt,
    ),
    // one live export per identical request; terminal rows never collide
    uqExcelExportActive: uniqueIndex("uq_excel_export_active")
      .on(table.ownerUserId, table.requestHash)
      .where(sql`${table.status} IN ('queued', 'running', 'cancelling')`),
    // the claim reads the oldest queued row of one lane
    idxExcelExportLaneCreated: index("idx_excel_export_lane_created").on(
      table.lane,
      table.status,
      table.createdAt,
    ),
  })
);

/* =========================================================
   CLIP MKV CACHE
========================================================= */
// One merged .mkv per ingest. The row dies with its ingest, so a teardown that
// removes the prefix takes the cache reference with it.
export const clipMkvCache = pgTable(
  "clip_mkv_cache",
  {
    ingestId: integer("ingest_id")
      .primaryKey()
      .references(() => recordingIngest.ingestId, { onDelete: "cascade" }),

    // a hit needs the same ingest AND the same segment count
    segmentCount: integer("segment_count").notNull(),
    objectKey: text("object_key").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    // a read updates this first, so the sweep never removes a live file
    lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    idxClipMkvCacheLastUsed: index("idx_clip_mkv_cache_last_used").on(table.lastUsedAt),
  })
);

// One durable export job per clip: the HTTP handler queues, the row carries the
// state a polling client reads after a restart.
export const clipExportStatus = pgEnum("clip_export_status", [
  "processing",
  "ready",
  "failed",
]);

export const clipExportJob = pgTable(
  "clip_export_job",
  {
    jobId: integer("job_id").primaryKey().generatedByDefaultAsIdentity(),
    clipId: integer("clip_id")
      .notNull()
      .unique()
      .references(() => videoClip.clipId, { onDelete: "cascade" }),

    status: clipExportStatus("status").notNull().default("processing"),
    progress: integer("progress").notNull().default(0),
    objectKey: text("object_key"),
    filename: text("filename"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    error: text("error"),

    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true, mode: "date" }),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    idxClipExportJobStatus: index("idx_clip_export_job_status").on(table.status),
  })
);

/* =========================================================
   PIPELINE EVENT LOG — session > clip > event
   New shape for PIPELINE inspection: one long video per shift and a
   timestamp/KP event log. Old result_pipeline stays untouched.
   ========================================================= */

// One Excel sheet imported from the event log workbook.
export const pipelineSession = pgTable(
  "pipeline_session",
  {
    sessionId: integer("pipeline_session_id").primaryKey().generatedByDefaultAsIdentity(),

    resultId: integer("result_id")
      .notNull()
      .references(() => result.resultId, { onDelete: "cascade" }),

    // sheet name, e.g. V001R
    sheetName: text("sheet_name").notNull(),
    // 'DS' | 'NS', parsed from the title row; null when it does not parse
    direction: text("direction"),
    // 'asc' | 'desc' — descending sheets keep their row order
    kpDirection: text("kp_direction").notNull().default("asc"),
    kpStart: numeric("kp_start", { precision: 12, scale: 3 }),
    kpEnd: numeric("kp_end", { precision: 12, scale: 3 }),
    sessionDate: timestamp("session_date", { withTimezone: true, mode: "date" }),
    sourceFileName: text("source_file_name"),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    // one sheet imports once per result
    uqPipelineSessionSheet: unique("pipeline_session_result_sheet_unique").on(
      table.resultId,
      table.sheetName
    ),
    idxPipelineSessionResult: index("idx_pipeline_session_result").on(table.resultId),
  })
);

// One uploaded video file inside a session. A session may hold several.
export const pipelineClip = pgTable(
  "pipeline_clip",
  {
    clipId: integer("pipeline_clip_id").primaryKey().generatedByDefaultAsIdentity(),

    sessionId: integer("pipeline_session_id")
      .notNull()
      .references(() => pipelineSession.sessionId, { onDelete: "cascade" }),

    // 1-based order inside the session
    sequence: integer("sequence").notNull(),

    originalFileName: text("original_file_name"),
    kpStart: numeric("kp_start", { precision: 12, scale: 3 }),
    kpEnd: numeric("kp_end", { precision: 12, scale: 3 }),
    // set by ffprobe at finalize
    durationMs: integer("duration_ms"),

    storageStem: text("storage_stem"),
    contentType: text("content_type"),
    fileSizeBytes: bigint("file_size_bytes", { mode: "number" }),
    browserPlayable: boolean("browser_playable"),
    uploadStatus: videoClipUploadStatus("upload_status").notNull().default("pending"),
    multipartUploadId: text("multipart_upload_id"),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    uqPipelineClipSequence: unique("pipeline_clip_session_sequence_unique").on(
      table.sessionId,
      table.sequence
    ),
    idxPipelineClipSession: index("idx_pipeline_clip_session").on(table.sessionId),
  })
);

// One log row: event type, KP, time, position, task code, CP reading.
export const pipelineEvent = pgTable(
  "pipeline_event",
  {
    eventId: integer("pipeline_event_id").primaryKey().generatedByDefaultAsIdentity(),

    sessionId: integer("pipeline_session_id")
      .notNull()
      .references(() => pipelineSession.sessionId, { onDelete: "cascade" }),

    // data-row order, 0-based; never sorted
    rowIndex: integer("row_index").notNull(),
    // free string, no enum: logs carry 20+ types incl. free-text remarks
    eventType: text("event_type").notNull(),
    eventAt: timestamp("event_at", { withTimezone: true, mode: "date" }),
    startTime: time("start_time", { precision: 0 }),
    videoTimestampSec: integer("video_timestamp_sec"),
    remarks: text("remarks").notNull().default(""),
    kp: numeric("kp", { precision: 12, scale: 3 }),
    easting: numeric("easting", { precision: 12, scale: 3 }),
    northing: numeric("northing", { precision: 12, scale: 3 }),
    comment: text("comment").notNull().default(""),
    taskCode: text("task_code"),
    cpMv: integer("cp_mv"),

    // span/bend pairs: both rows point at the start row
    pairId: integer("pair_id"),

    ...createdAt,
    ...updatedAt,
  },
  (table) => ({
    videoTimestampNonnegative: check("pipeline_event_video_timestamp_nonnegative", sql`${table.videoTimestampSec} >= 0`),
    idxPipelineEventRow: index("idx_pipeline_event_session_row").on(
      table.sessionId,
      table.rowIndex
    ),
    idxPipelineEventType: index("idx_pipeline_event_session_type").on(
      table.sessionId,
      table.eventType
    ),
    fkPipelineEventPair: foreignKey({
      columns: [table.pairId],
      foreignColumns: [table.eventId],
      name: "pipeline_event_pair_fk",
    }).onDelete("set null"),
  })
);

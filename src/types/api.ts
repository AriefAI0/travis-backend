// Mirror of the app's src/shared DTO contract (spec: one file, no redesign).
// Data types only — the app's renderer-side *Api interfaces stay app-side.
// Below the mirrors: zod request schemas (server-only vocabulary) that gate
// the SAME shapes at the REST boundary.
import { z } from "zod";
import { ACTIONS, isGrantable, SUBJECTS } from "../lib/auth/permissions";
import { MIN_PASSWORD_LENGTH } from "../lib/auth/auth";

/* =========================================================
   structure (app: src/shared/structure.ts)
========================================================= */
export type ItemStatus = "not_set" | "pending" | "complete";

export type ProjectStructureItemNode = {
  itemId: number;
  componentId: number;
  itemLabel: string;
  position: string | null;
  status: ItemStatus | null;
};

export type CreateAssetInput = {
  projectId: number;
  name: string;
};

export type UpdateAssetInput = {
  name: string;
};

export type CreateComponentInput = {
  assetId: number;
  name: string;
};

export type UpdateComponentInput = {
  name: string;
};

export type CreateItemInput = {
  componentId: number;
  itemLabel: string;
  position?: string | null;
  status?: ItemStatus | null;
};

export type UpdateItemInput = {
  itemLabel?: string;
  position?: string | null;
  status?: ItemStatus | null;
};

export type AssetRecord = {
  assetId: number;
  projectId: number;
  name: string;
  assetType: string | null;
};

export type ComponentRecord = {
  componentId: number;
  assetId: number;
  projectId: number;
  name: string;
};

export type ItemRecord = {
  itemId: number;
  componentId: number;
  itemLabel: string;
  position: string | null;
  status: ItemStatus | null;
};

export type ProjectStructureComponentNode = {
  componentId: number;
  assetId: number;
  projectId: number;
  name: string;
  items: ProjectStructureItemNode[];
};

export type ProjectStructureAssetNode = {
  assetId: number;
  projectId: number;
  name: string;
  assetType: string | null;
  components: ProjectStructureComponentNode[];
};

/* =========================================================
   project (app: src/shared/project.ts)
========================================================= */
export type ProjectDashboardItem = {
  projectId: number;
  // per-org ordinal: the number a user reads. projectId is the identity.
  displayNumber: number;
  title: string;
  description: string | null;
  documentId: string | null;
  totalAssets: number;
  totalComponents: number;
  totalItems: number;
  completedItems: number;
  pendingItems: number;
  overallProgress: number;
};

export type CreateProjectInput = {
  title: string;
  description?: string | null;
  documentId?: string | null;
};

export type UpdateProjectInput = {
  title: string;
  description?: string | null;
  documentId?: string | null;
};

export type ProjectRecord = {
  projectId: number;
  // per-org ordinal: the number a user reads. projectId is the identity.
  displayNumber: number;
  title: string;
  description: string | null;
  documentId: string | null;
};

/* =========================================================
   result (app: src/shared/result.ts)
========================================================= */
// mirrors the pgEnum inspection_type exactly (incl. RA)
export type InspectionTypeCode = "GVI" | "CVI" | "DVI" | "MGI" | "CP" | "FMD" | "SCOUR" | "BSI" | "CAISSON" | "CGB" | "RISER" | "SEABED" | "PIPELINE" | "RA";

export type MgiDetail = {
  resultId: number;
  noMgObserved: number;
  criteriaPreset: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type MgiFindingDetail = {
  findingId: number;
  resultMgiId: number;
  growthType: string | null;
  species: string;
  speciesOtherText: string | null;
  coveragePercent: number | null;
  thicknessMm: number | null;
  remarks: string | null;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
};

export type CpDetail = {
  resultId: number;
  anodeType: string | null;
  voltageMv: number | null;
  depletion: string | null;
  anodeWidth: number | null;
  anodeHeight: number | null;
  anodeLength: number | null;
  widestPit: number | null;
  deepestPit: number | null;
  createdAt: string;
  updatedAt: string;
};

export type FmdDetail = {
  resultId: number;
  depthEl: number | null;
  initialAttempt: "dry" | "flooded" | "na";
  additionalAttempt1: "dry" | "flooded" | "na";
  additionalAttempt2: "dry" | "flooded" | "na";
  additionalAttempt3: "dry" | "flooded" | "na";
  createdAt: string;
  updatedAt: string;
};

export type ScourDetail = {
  resultId: number;
  locationLeg1: string;
  locationLeg2: string;
  dimA: number | null;
  dimB: number | null;
  dimC: number | null;
  expLeg1: "yes" | "no";
  expLeg2: "yes" | "no";
  heightExpLeg1: number | null;
  heightExpLeg2: number | null;
  createdAt: string;
  updatedAt: string;
};


export type GviCPFindingDetail = {
  findingId: number;
  resultGviId: number;
  value: number | null;
  remark: string | null;
  // null on readings saved before the tool split the two methods
  cpMethod: "contact" | "proximity" | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type GviMgiFindingDetail = {
  findingId: number;
  resultGviMgiId: number;
  depth: number | null;
  softCoveragePercent: number | null;
  hardCoveragePercent: number | null;
  remarks: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type GviMgiDetail = {
  resultId: number;
  createdAt: string;
  updatedAt: string;
};

export type GviDetail = {
  resultId: number;
  depthEl: number | null;
  condition: "ok" | "not_ok";
  createdAt: string;
  updatedAt: string;
  cpFindings: GviCPFindingDetail[];
  mgi: {
    detail: GviMgiDetail;
    findings: GviMgiFindingDetail[];
  } | null;
};


export type CviPositionDetail = {
  clockPosition: string;
  utMm: number | null;
  findings: string | null;
  sortOrder: number;
  createdAt: string;
};

export type CviMemberDetail = {
  memberType: "chord" | "brace";
  positions: CviPositionDetail[];
};

export type CviFindingDetail = {
  findingId: number;
  resultId: number;
  value: number | null;
  remark: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type CviDetail = {
  resultId: number;
  datumReference: string | null;
  nominalWallMm: number | null;
  members: CviMemberDetail[];
  cpFindings: CviFindingDetail[];
  createdAt: string;
  updatedAt: string;
};

export type DviPositionDetail = {
  clockPosition: string;
  utMm: number | null;
  findings: string | null;
  createdAt: string;
};

export type DviDetail = {
  resultId: number;
  datumReference: string | null;
  memberType: "chord" | "brace";
  positions: DviPositionDetail[];
  cpPotentialMv: number | null;
  createdAt: string;
  updatedAt: string;
};

export type BsiMissingPartDetail = {
  position: string;
  sortOrder: number;
};

export type BsiDetail = {
  resultId: number;
  clampType: string | null;
  depthEl: number | null;
  clampBoltNutQuantity: number | null;
  outboardClampCP: number | null;
  cpAnomalyRecommendation: string | null;
  hingePin: boolean | null;
  hingeBoltNutQuantity: number | null;
  liners: boolean | null;
  inboardGapCondition: "gap" | "no_gap";
  inboardEstimateGap: number | null;
  inboardAlignmentCondition: "aligned" | "misaligned";
  inboardMisalignedPosition: "top" | "mid" | "bottom" | null;
  inboardAnomalyRecommendation: string | null;
  outboardGapCondition: "gap" | "no_gap";
  outboardEstimateGap: number | null;
  outboardAlignmentCondition: "aligned" | "misaligned";
  outboardMisalignedPosition: "top" | "mid" | "bottom" | null;
  outboardAnomalyRecommendation: string | null;
  clampMissingBolts: BsiMissingPartDetail[];
  clampMissingWashers: BsiMissingPartDetail[];
  hingeMissingBolts: BsiMissingPartDetail[];
  hingeMissingWashers: BsiMissingPartDetail[];
  createdAt: string;
  updatedAt: string;
};



export type CgbDetail = {
  resultId: number;
  movement: "yes" | "no" | null;
  remark: string | null;
  debris: "yes" | "no" | null;
  debrisType: string | null;
  createdAt: string;
  updatedAt: string;
};


export type RiserDetail = {
  resultId: number;

  touchdownDistanceFromRiserBend: string | null;
  riserBendDistanceToMudbraceMember: string | null;
  riserBendHeightToSeabed: string | null;

  coatingStatus: "present" | "not-present" | null;
  coatingCondition: "good" | "peel-off" | null;

  kneeBrace: "yes" | "no" | null;

  debris: "yes" | "no" | null;
  debrisType: string;

  anomaly: "yes" | "no" | null;
  recommendation: string;

  restrictedAccess: "yes" | "no" | null;

  createdAt: string;
  updatedAt: string;
};


export type CiCpFindingDetail = {
  findingId: number;
  resultId: number;
  cpMv: string | null;
  remarks: string;
  createdAt: string;
  updatedAt: string;
};

export type CiDetail = {
  resultId: number;

  visualDamage: boolean | null;
  visualDamageRecommendation: string;

  debrisPresent: boolean | null;
  debrisRecommendation: string;

  gratingPresent: boolean | null;
  gratingBlockage: "0_25" | "25_50" | "50_75" | "75_100" | null;
  gratingAnomalyRecommendation: string;

  associatedPipesRecommendation: string;
  gviAssociatedPipes: { pipeId: number; position: string }[];

  cpFindings: CiCpFindingDetail[];

  createdAt: string;
  updatedAt: string;
};


export type SeabedFindingDetail = {
  findingId: number;
  resultId: number;
  rangeMeters: string | null;
  fixes: string;
  debris: "yes" | "no" | null;
  debrisType: string;
  createdAt: string;
  updatedAt: string;
};

export type SeabedDetail = {
  resultId: number;
  findings: SeabedFindingDetail[];
  createdAt: string;
  updatedAt: string;
};


export type PiFindingDetail = {
  findingId: number;
  resultId: number;

  category:
    | "damage"
    | "debris"
    | "riser_bend"
    | "stabilization"
    | "burial"
    | "freespans"
    | "leak_observation"
    | "Crossings"
    | "features"
    | "anode";

  damageDimensions: string;
  damageType:
    | "bare_metal"
    | "crack"
    | "groove"
    | "bitumen_exposed"
    | "reinforcement_bar_exposed"
    | "dent"
    | null;

  debrisType: "hard" | "soft" | null;
  debrisDescription: string;

  riserBendCondition:
    | "seabed_support"
    | "stabilization"
    | "in_suspension"
    | null;

  stabilizationType: string;
  stabilizationCondition: "supporting" | "not_supporting" | null;

  burialStart: string;
  burialEnd: string;

  freespansStart: string;
  freespansEnd: string;
  freespansLength: string;
  freespansHeight: string;

  leakType: string;
  leakDescription: string;

  crossingType: "over" | "under" | null;
  crossingContact: "touching" | "not_touching" | null;
  crossingGapDistance: string;
  crossingDamageMovement: string;

  featuresType: string;
  featuresCondition: "good" | "bad" | "damage" | null;

  anodeCpValue: string;
  anodeDepletion: string;
  anodeKp: string;

  remarks: string;

  createdAt: string;
  updatedAt: string;
};

export type PiDetail = {
  resultId: number;
  location: string;
  depthEl: string | null;
  orientation:
    | "12_oclock"
    | "1_oclock"
    | "2_oclock"
    | "3_oclock"
    | "4_oclock"
    | "5_oclock"
    | "6_oclock"
    | "7_oclock"
    | "8_oclock"
    | "9_oclock"
    | "10_oclock"
    | "11_oclock"
    | null;

  findings: PiFindingDetail[];

  createdAt: string;
  updatedAt: string;
};


export type ClipEventMarkerInput = {
  clipId: number;
  positionMs: number;
};

export type ClipEventMarker = ClipEventMarkerInput & {
  markerId: number;
};

export type UploadedClipDownload = {
  url: string;
  // original upload name, so the browser saves the file the user picked
  fileName: string;
  contentType: string | null;
  fileSizeBytes: number | null;
};

export type ItemResultSidebarClip = {
  clipId: number;
  resultId: number;
  // live clips stream as HLS, uploaded clips play from their own object
  sourceKind: "live" | "uploaded";
  contentType: string | null;
  uploadStatus: "pending" | "ready" | "failed";
  // uploads only, from ffprobe at finalize; false means "download to play"
  browserPlayable: boolean | null;
  // relative HLS path with a clip-scoped token; null until segment zero is stored
  videoUrl: string | null;
  // no clip still producer yet; the card falls back to the result's first image
  thumbnailUrl: string | null;
  startOffsetMs: number;
  endOffsetMs: number | null;
  durationMs: number | null;
  startEpochMs: number;
  endEpochMs: number | null;
  eventMarkers: ClipEventMarker[];
};

export type ItemResultSidebarImage = {
  imageId: number;
  storageStem: string;
  contentType: string;
  // true when the annotated twin exists; reads pick the leaf without a probe
  hasAnnotated: boolean;
  remarks: string | null;
  // presigned GET (annotated leaf when it exists); minted per read, expires
  url: string;
};

export type ItemResultSidebarEntry = {
  resultId: number;
  inspectionTypeCode: InspectionTypeCode;
  inspectionTypeName: string; // display-friendly (same as code in the app)
  projectId: number;
  assetId: number;
  componentId: number;
  itemId: number;
  sessionId: number;
  remarks: string | null;
  createdAt: string;
  updatedAt: string;
  images: ItemResultSidebarImage[];
  // first snip (lowest imageId) minted as the card poster
  posterUrl: string | null;
  clips: ItemResultSidebarClip[];
};

export type ItemResultSidebarSession = {
  sessionId: number;
  sessionItemId: number;
  sessionName: string | null;
  // per-project ordinal. Auto-created sessions carry no name, so this is the
  // label the UI shows: `Session ${sessionDisplayNumber}`.
  sessionDisplayNumber: number | null;
  results: ItemResultSidebarEntry[];
};

export type ItemResultSidebarData = {
  itemId: number;
  itemLabel: string;
  position: string | null;
  status: ItemStatus | null;
  sessions: ItemResultSidebarSession[];
};

export type ResultMgiWithFindings = {
  detail: {
    resultId: number;
    noMgObserved: number;
    criteriaPreset: string | null;
    createdAt: string;
    updatedAt: string;
  };
  findings: Array<{
    findingId: number;
    resultMgiId: number;
    growthType: string | null;
    species: string;
    speciesOtherText: string | null;
    coveragePercent: number | null;
    thicknessMm: number | null;
    remarks: string | null;
    sortOrder: number;
    createdAt: string;
    updatedAt: string;
  }>;
};

export type ProjectRecordingListItem = {
  sessionId: number;
  sessionName: string | null;
  // per-project ordinal: the recording card's title when the name is null
  sessionDisplayNumber: number;
  startEpoch: number | null; // epoch seconds, as stored
  endEpoch: number | null;
  durationMs: number | null;
  // presigned card still from the timeline job; null until it has run
  thumbnailUrl: string | null;
};

export type ProjectResultSummaryRow = {
  resultId: number;
  createdAt: string;
  inspectionTypeCode: InspectionTypeCode;
  descriptionId: number | null;
  partCodeId: number | null;
  remarks: string | null;
  resultValue: string;
  // the anomaly report filters on the class; both reports drop RA marks
  resultClass: "normal" | "anomaly";
  isRa: boolean;
};

// one finding row of a PIPELINE summary
export type PipelineSummaryFinding = {
  category: string;
  damageDimensions: string;
  damageType: string | null;
  debrisType: string | null;
  debrisDescription: string;
  riserBendCondition: string | null;
  stabilizationType: string;
  stabilizationCondition: string | null;
  burialStart: string;
  burialEnd: string;
  freespansStart: string;
  freespansEnd: string;
  freespansLength: string;
  freespansHeight: string;
  leakType: string;
  leakDescription: string;
  crossingType: string | null;
  crossingContact: string | null;
  crossingGapDistance: string;
  crossingDamageMovement: string;
  featuresType: string;
  featuresCondition: string | null;
  anodeCpValue: string;
  anodeDepletion: string;
  anodeKp: string;
  remarks: string;
};

export type ResultSummaryDetail = {
  condition?: "ok" | "not_ok";
  memberType?: "chord" | "brace";
  datumReference?: string | null;
  cpPotentialMv?: number | null;
  // CVI — schema-update model: member type sits on each position, CP on findings
  memberTypes?: ("chord" | "brace")[];
  cpValues?: (number | null)[];
  // GVI — depth and CP findings sit beside the condition
  // (depthEl is shared with PIPELINE, declared once below)
  gviCp?: number | null;
  // SCOUR — one typed location and one exposed answer per leg
  locationLeg1?: string | null;
  locationLeg2?: string | null;
  expLeg1?: "yes" | "no" | null;
  expLeg2?: "yes" | "no" | null;
  voltageMv?: number | null;
  anodeType?: string | null;
  depletion?: string | null;
  anodeWidth?: number | null;
  anodeHeight?: number | null;
  anodeLength?: number | null;
  widestPit?: number | null;
  deepestPit?: number | null;
  initialAttempt?: "dry" | "flooded" | "na";
  noMgObserved?: number;
  findingCount?: number;
  clampType?: string | null;
  // CGB — clearance/debris bucket summary
  movement?: "yes" | "no" | null;
  remark?: string | null;
  debris?: "yes" | "no" | null;
  debrisType?: string | null;
  // RISER summary
  touchdownDistanceFromRiserBend?: number | null;
  riserBendDistanceToMudbraceMember?: number | null;
  riserBendHeightToSeabed?: number | null;
  coatingStatus?: string | null;
  coatingCondition?: string | null;
  kneeBrace?: "yes" | "no" | null;
  anomaly?: "yes" | "no" | null;
  recommendation?: string | null;
  restrictedAccess?: "yes" | "no" | null;
  // CAISSON summary
  visualDamage?: boolean | null;
  visualDamageRecommendation?: string;
  debrisPresent?: boolean | null;
  debrisRecommendation?: string;
  gratingPresent?: boolean | null;
  gratingBlockage?: string | null;
  gratingAnomalyRecommendation?: string;
  associatedPipesRecommendation?: string;
  associatedPipes?: { position: string }[];
  cpFindings?: { cpMv: string | null; remarks: string }[];
  // SEABED summary
  seabedFindings?: {
    rangeMeters: number | null;
    fixes: string;
    debris: "yes" | "no" | null;
    debrisType: string;
  }[];
  // PIPELINE summary
  location?: string;
  depthEl?: number | null;
  orientation?: string | null;
  pipelineFindings?: PipelineSummaryFinding[];
};

export type ResultEvidence = {
  clips: ItemResultSidebarClip[];
  images: ItemResultSidebarImage[];
};

// Durable MKV export state for one clip.
// Poll view of one export job, keyed by jobId so the client never guesses.
export type ClipExportJobStatus = {
  jobId: number;
  clipId: number;
  status: "queued" | "running" | "done" | "failed";
  // percent: the merge reports none, so only a finished job knows 100
  progress: number;
  error: string | null;
};

export type ClipExportState = {
  clipId: number;
  state: "processing" | "ready" | "failed";
  filename: string | null;
  sizeBytes: number | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
  progress: number;
};

/**
 * One result's form state, straight off the row — no detail-table joins.
 * Continue uses it to prefill a new row: `submittedPayload` is the app's own
 * stop payload, so the new tool instance seeds from the same shape it sends.
 */
export type InspectionFormFieldRow = {
  inspectionFormFieldId: number;
  label: string;
  dataType: string;
  required: boolean;
  isBuiltin: boolean;
  displayOrder: number;
};

export type InspectionFormView = {
  inspectionFormId: number;
  inspectionTypeCode: string;
  version: number;
  fields: InspectionFormFieldRow[];
};

export type ResultFormState = {
  resultId: number;
  remarks: string | null;
  customValues: Record<string, unknown> | null;
  layer: number | null;
  inspectionTypeCode: InspectionTypeCode;
  sessionId: number | null;
  masterEndMs: number | null;
  submittedPayload: unknown;
  resultClass: "normal" | "anomaly";
  inspectionFormId: number | null;
  inspectionForm: InspectionFormView | null;
  updatedAt: string;
};

/* =========================================================
   playbackWorkspace (app: src/shared/playbackWorkspace.ts)
========================================================= */
export type MasterVideoTimelineThumbnail = {
  thumbnailId: number;
  sessionId: number;
  timestampMs: number;
  storageStem: string;
  width: number;
  height: number;
  sizeBytes: number;
  // presigned GET, minted per read; null when the stem has no object yet
  url: string | null;
};

export type MasterVideoPlaybackEvent = {
  eventId: string;
  resultId: number;
  clipId: number;
  inspectionTypeCode: InspectionTypeCode;
  itemLabel: string;
  assetName: string;
  componentName: string;
  startOffsetMs: number;
  endOffsetMs: number | null;
  remarks: string | null;
  images: ItemResultSidebarImage[];
  imageCount: number;
  // relative clip playlist with a clip-scoped token; null until segment zero
  videoUrl: string | null;
  // presigned clip still; null until the clip still job has run
  thumbnailUrl: string | null;
};

export type MasterVideoPlaybackData = {
  sessionId: number;
  sessionName: string | null;
  // per-project ordinal: the playback header's label when the name is null
  sessionDisplayNumber: number | null;
  startEpoch: number | null;
  endEpoch: number | null;
  // master row duration at close, else the open ingest's live duration
  durationMs: number | null;
  // derived from the ingest, never stored: an open ingest means recording
  recordingStatus: "recording" | "finalized";
  // relative playback path carrying a scoped token; null until segment zero is
  // committed. Optional by design: the route mints it, the service never mints.
  hlsUrl?: string | null;
  thumbnails: MasterVideoTimelineThumbnail[];
  events: MasterVideoPlaybackEvent[];
};

/* =========================================================
   report gather (server aggregate of the app's reportDataGatherer DB walk;
   canvas composition + image reads stay app-side)
========================================================= */
export type ReportContentSignature = {
  resultIds: number[];
  updatedAtByResultId: Record<number, string>;
  generatedAt: string;
};

export type ReportGatherResult = {
  result: ItemResultSidebarEntry;
  sessionName: string | null;
  typedDetail:
    | CpDetail
    | FmdDetail
    | ScourDetail
    | GviDetail
    | CviDetail
    | DviDetail
    | ResultMgiWithFindings
    | CgbDetail
    | RiserDetail
    | CiDetail
    | SeabedDetail
    | PiDetail
    | null;
};

export type ReportGatherItem = {
  itemId: number;
  itemLabel: string;
  position: string | null;
  assetName: string;
  componentName: string;
  results: ReportGatherResult[];
};

export type ReportGatherData = {
  project: ProjectRecord | null;
  items: ReportGatherItem[];
  signature: ReportContentSignature;
};

/* =========================================================
   request schemas (zod) — gate the mirrored inputs at /api/v1
========================================================= */

// body ids are JSON numbers; params/queries coerce from strings
const id = z.number().int().positive();
const optionalText = z.string().min(1).nullable().optional();
const itemStatus = z.enum(["not_set", "pending", "complete"]);
export const inspectionType = z.enum(["GVI", "CVI", "DVI", "MGI", "CP", "FMD", "SCOUR", "BSI", "CGB", "RISER", "CAISSON", "SEABED", "PIPELINE"]);

// projects — Create/UpdateProjectInput share one shape (title required)
export const projectInputSchema = z.object({
  title: z.string().min(1),
  description: optionalText,
  documentId: optionalText,
});

// platform structure — one blob per project; unknown keys (conductors, rows,
// anodes, metadata) pass through untouched
const platformNodeSchema = z.looseObject({
  id: z.string().min(1),
  x: z.number().finite(),
  y: z.number().finite(),
  z: z.number().finite(),
});

const platformMemberSchema = z.looseObject({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
});

export const platformStructureInputSchema = z.looseObject({
  nodes: z.array(platformNodeSchema).max(20000),
  members: z.array(platformMemberSchema).max(50000),
});

// structure
export const createAssetSchema = z.object({ projectId: id, name: z.string().min(1) });
export const updateAssetSchema = z.object({ name: z.string().min(1) });
export const createComponentSchema = z.object({ assetId: id, name: z.string().min(1) });
export const updateComponentSchema = z.object({ name: z.string().min(1) });
export const createItemSchema = z.object({
  componentId: id,
  itemLabel: z.string().min(1),
  position: optionalText,
  status: itemStatus.nullable().optional(),
});
// app parity: status null means "no change" -> strip to undefined
const itemStatusPatch = itemStatus
  .nullable()
  .optional()
  .transform((v) => (v === null ? undefined : v));
export const updateItemSchema = z.object({
  itemLabel: z.string().min(1).optional(),
  position: optionalText,
  status: itemStatusPatch,
});

/* =========================================================
   task tree — response nodes (Project > Task Group > Task Code
   > Description > Type > Part Code)
========================================================= */
export type TaskStructurePartCodeNode = {
  partCodeId: number;
  code: string;
};

export type TaskStructureTypeNode = {
  typeId: number;
  code: string;
  partCodes: TaskStructurePartCodeNode[];
};

export type TaskStructureDescriptionNode = {
  descriptionId: number;
  label: string;
  types: TaskStructureTypeNode[];
};

export type TaskStructureTaskCodeNode = {
  taskCodeId: number;
  code: string;
  descriptions: TaskStructureDescriptionNode[];
};

export type TaskStructureTaskGroupNode = {
  taskGroupId: number;
  code: string;
  taskCodes: TaskStructureTaskCodeNode[];
};

/* task tree — request schemas. Every level carries one identifying field:
   `code`, or `label` for a description. */
export const createTaskGroupSchema = z.object({
  projectId: id,
  code: z.string().min(1),
});
export const updateTaskGroupSchema = z.object({
  code: z.string().min(1).optional(),
});
export const createTaskCodeSchema = z.object({
  taskGroupId: id,
  code: z.string().min(1),
});
export const updateTaskCodeSchema = z.object({
  code: z.string().min(1).optional(),
});
export const createDescriptionSchema = z.object({
  taskCodeId: id,
  label: z.string().min(1),
});
export const updateDescriptionSchema = z.object({
  label: z.string().min(1).optional(),
});
// create a type under a description; same code under it is refused
export const createTypeSchema = z.object({
  descriptionId: id,
  code: z.string().min(1),
});
export const updateTypeSchema = z.object({
  code: z.string().min(1).optional(),
});
export const createPartCodeSchema = z.object({
  typeId: id,
  code: z.string().min(1),
});
export const updatePartCodeSchema = z.object({
  code: z.string().min(1).optional(),
});
// project type vocabulary: the distinct type codes already used in the tree
export const typeCatalogQuerySchema = z.object({ q: z.string().min(1).optional() });

// The five levels a grid row can point at. A delete selection is a set of these.
export const taskStructureNodeKindSchema = z.enum([
  "task_group",
  "task_code",
  "description",
  "type",
  "part_code",
]);
export type TaskStructureNodeKind = z.infer<typeof taskStructureNodeKindSchema>;

// One request carries a whole ticked selection, so the cap is generous but present.
export const bulkDeleteTaskStructureSchema = z.object({
  mode: z.enum(["preview", "delete"]),
  // Confirms discarding unfinished inspections whose capture already stopped.
  // Never overrides a live capture.
  force: z.boolean().optional(),
  nodes: z
    .array(
      z.object({
        kind: taskStructureNodeKindSchema,
        id: z.number().int().positive(),
      }),
    )
    .min(1)
    .max(500),
});

// One import carries a whole sheet. A row names the levels it fills, and a null
// description, type, or part code means the row stops at the level above it.
export const importTaskStructureSchema = z.object({
  projectId: id,
  mode: z.enum(["append", "replace"]),
  // preview: the same walk and the same counts, rolled back before it commits
  dryRun: z.boolean().optional(),
  rows: z
    .array(
      z.object({
        taskGroup: z.string().min(1),
        taskCode: z.string().min(1),
        description: z.string().min(1).nullable(),
        type: z.string().min(1).nullable(),
        partCode: z.string().min(1).nullable(),
        preAssigned: z.array(z.string().min(1)).max(20),
      }),
    )
    .min(1)
    .max(20000),
});

export type ImportRowInput = z.infer<typeof importTaskStructureSchema>["rows"][number];
export type ImportTaskStructureInput = z.infer<typeof importTaskStructureSchema>;

// What one import did, in the words the import dialog shows the operator.
// Rows with no usable task code never reach here: the app drops them as it reads
// the sheet, so `total` always equals `imported + matched`.
export type ImportTaskStructureSummary = {
  rows: {
    total: number;
    // the row's deepest node was new
    imported: number;
    // every node in the row already existed, so the row wrote nothing
    matched: number;
  };
  nodesCreated: number;
  inspections: {
    planned: number;
    // idempotent: the pair was already planned, which is not an error
    alreadyPlanned: number;
    // a code outside the seven, or a row with no target the route accepts
    skipped: number;
  };
};

/* inspection forms — save-on-confirm posts the custom fields only;
   builtins come from the server registry, never the request */
export const formDataType = z.enum(["integer", "decimal", "text", "boolean"]);
export const inspectionFormCustomFieldSchema = z.object({
  label: z.string().min(1),
  dataType: formDataType,
  required: z.boolean().optional(),
  displayOrder: z.number().int().nonnegative(),
});
export const saveInspectionFormSchema = z.object({
  customFields: z.array(inspectionFormCustomFieldSchema),
});
export const inspectionTypeParamSchema = z.enum(["GVI", "CVI", "DVI", "MGI", "CP", "FMD", "SCOUR", "BSI", "CGB", "RISER", "CAISSON", "SEABED", "PIPELINE"]);

// the accepted codes, for error text and pickers; one source with the schema above
export const INSPECTION_TYPE_CODES = inspectionTypeParamSchema.options;

/* Planned inspections — preassigned types on a target, before any session.
   One type per target; the table's unique constraint owns the rule. */
export const createPlannedInspectionSchema = z
  .object({
    projectId: id,
    inspectionTypeCode: inspectionType,
    descriptionId: id.optional(),
    partCodeId: id.optional(),
  })
  .refine((v) => (v.descriptionId !== undefined) !== (v.partCodeId !== undefined), {
    message: "exactly one of descriptionId or partCodeId is required",
  });

/* Restricted access — a blocked inspection attempt recorded as one RA result
   row on a target. The partial unique indexes own the one-mark-per-target
   rule; the type and the is_ra flag never come from the request. */
export const createRestrictedAccessSchema = z
  .object({
    projectId: id,
    descriptionId: id.optional(),
    partCodeId: id.optional(),
    remarks: optionalText,
  })
  .refine((v) => (v.descriptionId !== undefined) !== (v.partCodeId !== undefined), {
    message: "exactly one of descriptionId or partCodeId is required",
  });

/* Inspection lifecycle — task-tree targets, layer, master anchors. Layer
   values are 1 (main) and 2 (one ad-hoc child); a third is refused. */
export const startInspectionSchema = z
  .object({
    sessionId: id,
    layer: z.number().int().min(1).max(2),
    inspectionTypeCode: inspectionType,
    descriptionId: id.optional(),
    partCodeId: id.optional(),
    remarks: optionalText,
    masterStartMs: z.number().int().nonnegative(),
  })
  .refine(
    (v) => (v.descriptionId !== undefined) !== (v.partCodeId !== undefined),
    { message: "exactly one of descriptionId or partCodeId is required" },
  );
export const clipEventMarkerInputSchema = z.object({
  clipId: id,
  positionMs: z.number().int().nonnegative(),
});

// upload-result create: a DRAFT result plus an optional whole-file manifest.
// The payload is validated at submit, not here; files may land later via the
// add-clip route. contentType drives the stored extension, closed list.
const uploadedClipSchema = z.object({
  fileName: z.string().min(1),
  contentType: z.enum(["video/mp4", "video/x-matroska", "video/quicktime"]),
  fileSizeBytes: z.number().int().positive(),
});
const uploadedImageSchema = z.object({
  fileName: z.string().min(1),
  contentType: z.enum(["image/png", "image/jpeg", "image/webp"]),
  fileSizeBytes: z.number().int().positive(),
});
export const createUploadedResultSchema = z
  .object({
    projectId: id,
    target: z.object({
      kind: z.enum(["description", "part_code"]),
      id,
    }),
    inspectionTypeCode: inspectionType,
    resultClass: z.enum(["normal", "anomaly"]).default("normal"),
    remarks: optionalText,
    payload: z.unknown().optional(),
    customValues: z.record(z.string(), z.unknown()).optional(),
    clips: z.array(uploadedClipSchema).max(10).default([]),
    images: z.array(uploadedImageSchema).max(50).default([]),
  })
  .strict();

// one more clip on an existing draft, after the dialog already opened
export const addUploadedClipSchema = uploadedClipSchema;

// submit: the metadata commit that flips a draft visible
export const submitUploadedResultSchema = z
  .object({
    payload: z.unknown(),
    remarks: optionalText,
    customValues: z.record(z.string(), z.unknown()).optional(),
    resultClass: z.enum(["normal", "anomaly"]).optional(),
  })
  .strict();

// Multipart finalize names the parts the client already uploaded.
export const finalizeUploadedClipSchema = z
  .object({
    parts: z
      .array(
        z.object({
          partNumber: z.number().int().min(1).max(10_000),
          etag: z.string().min(1),
        }),
      )
      .max(10_000)
      .default([]),
  })
  .strict();

// Part refresh is requested per batch while a large upload is still running.
export const uploadedClipPartsSchema = z
  .object({
    partNumbers: z.array(z.number().int().min(1).max(10_000)).min(1).max(50),
  })
  .strict();

export const stopInspectionSchema = z.object({
  remarks: optionalText,
  // typed detail payload — discriminated union checked in the service
  payload: z.unknown(),
  customValues: z.record(z.string(), z.unknown()).optional(),
  masterEndMs: z.number().int().nonnegative(),
  // result-level class; omitted keeps the column default
  resultClass: z.enum(["normal", "anomaly"]).optional(),
  // pending points from every take of this result
  eventMarkers: z.array(clipEventMarkerInputSchema).optional(),
  // validate everything a real stop would, then write nothing
  dryRun: z.boolean().optional(),
});

// Admin correction of a completed result. The row lock turns a stale
// expectedUpdatedAt into a 409 instead of a lost edit.
export const resultCorrectionSchema = z.object({
  remarks: optionalText,
  payload: z.unknown(),
  customValues: z.record(z.string(), z.unknown()).optional(),
  expectedUpdatedAt: z.string().min(1),
});

// sessions — service normalize only honors name today
export const createSessionSchema = z.object({ projectId: id, name: optionalText });
export const updateSessionSchema = z.object({ name: optionalText });

// batch reads for the report gatherer
export const resultIdsSchema = z.object({ resultIds: z.array(id) });

// batch target read — two id lists, capped so one call cannot fan out wide
export const targetIdsSchema = z
  .object({
    descriptionIds: z.array(id).default([]),
    partCodeIds: z.array(id).default([]),
  })
  .refine((body) => body.descriptionIds.length + body.partCodeIds.length <= 100, {
    message: "expected 100 or fewer ids",
  });

// evidence image write — contentType drives the stored extension.
// strict: an unknown key is a 400, matching the ingest create contract.
export const createResultImageSchema = z
  .object({
    contentType: z.enum(["image/png", "image/jpeg", "image/webp"]),
    remarks: optionalText,
  })
  .strict();

// A named image is removed for good; the explicit flag stops a stray DELETE.
export const permanentRemoveImageSchema = z
  .object({ confirmPermanentRemove: z.literal(true) })
  .strict();

// query params (string -> coerced)
const queryId = z.coerce.number().int().positive();
export const playbackQuerySchema = z.object({ projectId: queryId });
export const unfinishedRecordingsQuerySchema = z.object({
  projectId: queryId.optional(),
});
export const activeClipsQuerySchema = z.object({
  projectId: queryId.optional(),
  sessionId: queryId.optional(),
});

// The archive page: one resource at a time, or every readable one. `result` is
// absent on purpose — a result is removed directly, never through the archive.
export const archiveQuerySchema = z.object({
  resource: z
    .enum(["project", "session", "taskGroup", "taskCode", "description", "type", "partCode"])
    .optional(),
  search: z.string().trim().max(200).default(""),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/* ==========================================================
   inspections — typed detail payload union + lifecycle requests
   Payload shapes sourced from the app's
   task-tools/tools/<type>/*Types.ts; the CTI tables in
   src/db/schema.ts are the authority on nullability.
========================================================= */

export const mgiPayloadSchema = z.object({
  kind: z.literal("mgi"),
  version: z.literal(1),
  findings: z.array(
    z.object({
      id: z.string(),
      growthType: z.enum(["soft", "hard"]),
      species: z.string().min(1),
      speciesOtherText: z.string().nullish(),
      // slider-sourced: fractional values round at the integer column
      coveragePercent: z.number().min(0).max(100),
      thicknessMm: z.number(),
      remarks: z.string().nullish(),
    }),
  ),
  criteria: z.object({ preset: z.enum(["project_default", "client_cnc", "manual"]) }),
  noMgObserved: z.boolean(),
});

export const cpPayloadSchema = z.object({
  kind: z.literal("cp"),
  version: z.literal(1),
  anodeType: z.string().min(1),
  voltageMv: z.number().nullish(),
  depletion: z.string(),
  anodeWidth: z.number().nullish(),
  anodeHeight: z.number().nullish(),
  anodeLength: z.number().nullish(),
  widestPit: z.number().nullish(),
  deepestPit: z.number().nullish(),
});

const fmdAttemptValue = z.enum(["dry", "flooded", "na"]);

export const fmdPayloadSchema = z.object({
  kind: z.literal("fmd"),
  version: z.literal(1),
  depthEl: z.number().nullable(),
  initialAttempt: fmdAttemptValue,
  additionalAttempt1: fmdAttemptValue,
  additionalAttempt2: fmdAttemptValue,
  additionalAttempt3: fmdAttemptValue,
});

export const scourPayloadSchema = z.object({
  kind: z.literal("scour"),
  version: z.literal(2),
  locationLeg1: z.string().min(1),
  locationLeg2: z.string().min(1),
  dimA: z.number().nullable(),
  dimB: z.number().nullable(),
  dimC: z.number().nullable(),
  expLeg1: z.enum(["yes", "no"]),
  expLeg2: z.enum(["yes", "no"]),
  heightExpLeg1: z.number().nullable(),
  heightExpLeg2: z.number().nullable(),
});


export const gviPayloadSchema = z.object({
  kind: z.literal("gvi"),
  version: z.literal(1),
  depthEl: z.number().nullable(),
  gviCP: z.array(
    z.object({
      value: z.number().nullable(),
      remark: z.string(),
      method: z.enum(["contact", "proximity"]),
    }),
  ).optional(),
  mgi: z.array(
    z.object({
      depth: z.number().nullable(),
      softCoveragePercent: z.number().min(0).max(100),
      hardCoveragePercent: z.number().min(0).max(100),
      remarks: z.string(),
    }),
  ).optional(),
  condition: z.enum(["ok", "not_ok"]),
});



export const cviPayloadSchema = z.object({
  kind: z.literal("cvi"),
  version: z.literal(1),

  datumReference: z.string().min(1),
  nominalWallMm: z.number().nullable().nullish(),

  members: z.array(
    z.object({
      memberType: z.enum(["chord", "brace"]),
      positions: z.array(
        z.object({
          clockPosition: z.enum(["12", "3", "6", "9"]),
          utMm: z.number().nullable(),
          findings: z.string(),
        }),
      ),
    }),
  ),

  cpFindings: z.array(
    z.object({
      value: z.number().nullable(),
      remark: z.string(),
    }),
  ),
});


export const dviPayloadSchema = z.object({
  kind: z.literal("dvi"),
  version: z.literal(1),
  datumReference: z.string().min(1),
  memberType: z.enum(["chord", "brace"]),
  positions: z.array(
    z.object({
      // the app's CLOCK_POSITIONS const
      clockPosition: z.enum(["12", "3", "6", "9"]),
      utMm: z.number().nullable(),
      findings: z.string(),
    }),
  ),
  cpPotentialMv: z.number().nullable(),
});

// field names mirror the app's bsiTypes.ts payload verbatim (CPAnomalyRecommendation included)
const bsiMissingPosition = z.object({ position: z.string().min(1) });

export const bsiPayloadSchema = z.object({
  kind: z.literal("bsi"),
  version: z.literal(1),
  clampType: z.string().min(1),
  depthEl: z.number().nullish(),
  clampBoltNutQuantity: z.number().int().nullish(),
  clampMissingBolts: z.array(bsiMissingPosition),
  clampMissingWasher: z.array(bsiMissingPosition),
  outboardClampCP: z.number().nullish(),
  CPAnomalyRecommendation: z.string(),
  hingePin: z.boolean().nullish(),
  hingeBoltNutQuantity: z.number().int().nullish(),
  hingeMissingBolts: z.array(bsiMissingPosition),
  hingeMissingWasher: z.array(bsiMissingPosition),
  liners: z.boolean().nullish(),
  inboardGapCondition: z.enum(["gap", "no_gap"]),
  inboardEstimateGap: z.number().nullish(),
  inboardAlignmentCondition: z.enum(["aligned", "misaligned"]),
  inboardMisalignedPosition: z.enum(["top", "mid", "bottom"]).nullish(),
  inboardAnomalyRecommendation: z.string(),
  outboardGapCondition: z.enum(["gap", "no_gap"]),
  outboardEstimateGap: z.number().nullish(),
  outboardAlignmentCondition: z.enum(["aligned", "misaligned"]),
  outboardMisalignedPosition: z.enum(["top", "mid", "bottom"]).nullish(),
  outboardAnomalyRecommendation: z.string(),
});


export const cgbPayloadSchema = z.object({
  kind: z.literal("cgb"),
  version: z.literal(1),

  movement: z.enum(["yes", "no"]).nullable(),
  remark: z.string().nullable(),

  debris: z.enum(["yes", "no"]).nullable(),
  debrisType: z.string().nullable(),
});



export const riserPayloadSchema = z.object({
  kind: z.literal("riser"),
  version: z.literal(1),

  touchdownDistanceFromRiserBend: z.number().nullable(),

  riserBendDistanceToMudbraceMember: z.number().nullable(),
  riserBendHeightToSeabed: z.number().nullable(),

  coatingStatus: z.enum(["present", "not-present"]).nullable(),
  coatingCondition: z.enum(["good", "peel-off"]).nullable(),

  kneeBrace: z.enum(["yes", "no"]).nullable(),

  debris: z.enum(["yes", "no"]).nullable(),
  debrisType: z.string(),

  anomaly: z.enum(["yes", "no"]).nullable(),
  recommendation: z.string(),

  restrictedAccess: z.enum(["yes", "no"]).nullable(),
});


export const ciPayloadSchema = z.object({
  kind: z.literal("ci"),
  version: z.literal(1),

  cpFindings: z.array(
    z.object({
      cpMv: z.number().nullable(),
      remarks: z.string(),
    }),
  ),
  visualDamage: z.boolean().nullable(),
  visualDamageRecommendation: z.string(),

  debrisPresent: z.boolean().nullable(),
  debrisRecommendation: z.string(),

  gratingPresent: z.boolean().nullable(),
  gratingBlockage: z
    .enum(["0_25", "25_50", "50_75", "75_100"])
    .nullable(),

  gratingAnomalyRecommendation: z.string(),

  // optional: the current CAISSON form has no associated-pipe section
  gviAssociatedPipes: z.array(z.object({ position: z.string().min(1) })).nullish(),
  associatedPipesRecommendation: z.string().nullish(),
});

export const seabedPayloadSchema = z.object({
  kind: z.literal("seabed"),
  version: z.literal(1),

  findings: z.array(
    z.object({
      rangeMeters: z.number().nullable(),
      fixes: z.string(),
      debris: z.enum(["yes", "no"]).nullable(),
      debrisType: z.string(),
    }),
  ),
});


export const pipelinePayloadSchema = z.object({
  kind: z.literal("pipeline"),
  version: z.literal(1),

  location: z.string(),
  depthEl: z.number().nullable(),

  orientation: z.enum([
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
  ]).nullable(),

  findings: z.array(
    z.object({
      category: z.enum([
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
      ]),

      damageDimensions: z.string(),
      damageType: z.enum([
        "bare_metal",
        "crack",
        "groove",
        "bitumen_exposed",
        "reinforcement_bar_exposed",
        "dent",
      ]).nullable(),

      debrisType: z.enum(["hard", "soft"]).nullable(),
      debrisDescription: z.string(),

      riserBendCondition: z.enum([
        "seabed_support",
        "stabilization",
        "in_suspension",
      ]).nullable(),

      stabilizationType: z.string(),
      stabilizationCondition: z.enum([
        "supporting",
        "not_supporting",
      ]).nullable(),

      burialStart: z.string(),
      burialEnd: z.string(),

      freespansStart: z.string(),
      freespansEnd: z.string(),
      freespansLength: z.string(),
      freespansHeight: z.string(),

      leakType: z.string(),
      leakDescription: z.string(),

      crossingType: z.enum(["over", "under"]).nullable(),
      crossingContact: z.enum([
        "touching",
        "not_touching",
      ]).nullable(),
      crossingGapDistance: z.string(),
      crossingDamageMovement: z.string(),

      featuresType: z.string(),
      featuresCondition: z.enum([
        "good",
        "bad",
        "damage",
      ]).nullable(),

      anodeCpValue: z.string(),
      anodeDepletion: z.string(),
      anodeKp: z.string(),

      remarks: z.string(),
    }),
  ),
});



// one payload field, one union — never one API per inspection type
export const inspectionPayloadSchema = z.discriminatedUnion("kind", [
  mgiPayloadSchema,
  cpPayloadSchema,
  fmdPayloadSchema,
  scourPayloadSchema,
  gviPayloadSchema,
  cviPayloadSchema,
  dviPayloadSchema,
  bsiPayloadSchema,
  cgbPayloadSchema,
  riserPayloadSchema,
  ciPayloadSchema,
  seabedPayloadSchema,
  pipelinePayloadSchema
]);

export type InspectionPayload = z.infer<typeof inspectionPayloadSchema>;
export type MgiPayloadInput = z.infer<typeof mgiPayloadSchema>;
export type CpPayloadInput = z.infer<typeof cpPayloadSchema>;
export type FmdPayloadInput = z.infer<typeof fmdPayloadSchema>;
export type ScourPayloadInput = z.infer<typeof scourPayloadSchema>;
export type GviPayloadInput = z.infer<typeof gviPayloadSchema>;
export type CviPayloadInput = z.infer<typeof cviPayloadSchema>;
export type DviPayloadInput = z.infer<typeof dviPayloadSchema>;
export type BsiPayloadInput = z.infer<typeof bsiPayloadSchema>;
export type CgbPayloadInput = z.infer<typeof cgbPayloadSchema>;
export type RiserPayloadInput = z.infer<typeof riserPayloadSchema>;
export type CiPayloadInput = z.infer<typeof ciPayloadSchema>;
export type SeabedPayloadInput = z.infer<typeof seabedPayloadSchema>;
export type PiPayloadInput = z.infer<typeof pipelinePayloadSchema>;

/* ==========================================================
   report documents — one generated docx per row, edited in the browser
========================================================= */

export type ReportStatus = "generating" | "ready" | "error";

// what the app's report list renders; the bytes stay in MinIO
export type ReportListItem = {
  reportId: string;
  name: string;
  status: ReportStatus;
  // The scope the document was generated with. The app sends it back on a
  // retry, so a failed anomaly report cannot come back as a full one.
  scope: ReportScope;
  // set only while status is "error"
  errorDetail: string | null;
  // bumped on every write of the stored document; the editor sends it back
  version: number;
  createdAt: string;
  updatedAt: string;
};

// POST /api/v1/projects/:projectId/reports and PATCH /api/v1/reports/:reportId
// take one shape: the user-facing document name
export const reportNameSchema = z.object({ name: z.string().trim().min(1).max(200) });

// Which results a report gathers. `anomaly` keeps only anomaly-class results;
// RA marks are excluded from both.
export type ReportScope = "all" | "anomaly";

export const reportCreateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  scope: z.enum(["all", "anomaly"]).optional(),
});

// Remarks-only edit on an RA mark. An empty string clears them, like a null.
export const updateRestrictedAccessSchema = z.object({
  remarks: z.string().nullable().optional(),
});

/* ==========================================================
   datasheet documents — one docx and one pdf per inspection kind
========================================================= */

// CP_MEMBER is the GVI datasheet and UT is the CVI one: each pair reads the
// same results. DVI ships disabled until a template lands.
export const datasheetKinds = ["GVI", "CP_ANODE", "CP_MEMBER", "FMD", "SCOUR", "DVI", "UT"] as const;
export type DatasheetKind = (typeof datasheetKinds)[number];
export type DatasheetStatus = "generating" | "ready" | "error";

// what the app's datasheet list renders; the bytes stay in MinIO
export type DatasheetListItem = {
  datasheetId: string;
  name: string;
  kind: DatasheetKind;
  status: DatasheetStatus;
  // set only while status is "error"
  errorDetail: string | null;
  // why the PDF is missing while the docx is ready
  pdfError: string | null;
  createdAt: string;
  updatedAt: string;
};

// A ticked tree row. The app sends these keys, never result ids.
const datasheetTargetSchema = z.string().regex(/^(description|partCode):[1-9]\d*$/);

// Preview takes the same selection the generate will take, so card counts and
// the produced sheet cannot disagree.
export const datasheetPreviewSchema = z.object({
  targets: z.array(datasheetTargetSchema).min(1).max(2000),
  // when set, the answer also carries that kind's first rows
  kind: z.enum(datasheetKinds).optional(),
});

export const datasheetCreateSchema = z.object({
  kind: z.enum(datasheetKinds),
  targets: z.array(datasheetTargetSchema).min(1).max(2000),
  // omitted: named after the kind and the day
  name: z.string().trim().min(1).max(200).optional(),
});

/* =========================================================
   excel exports
========================================================= */

// The 13 result types. RA is a gap mark and never exports.
export const excelTypes = [
  "GVI",
  "CVI",
  "DVI",
  "MGI",
  "CP",
  "FMD",
  "SCOUR",
  "BSI",
  "CAISSON",
  "CGB",
  "RISER",
  "SEABED",
  "PIPELINE",
] as const;

export const excelMediaLevels = ["raw", "images", "clips"] as const;

// Same selection shape as a datasheet, plus one pipeline table: the session id.
const excelTargetSchema = z.union([
  datasheetTargetSchema,
  z.string().regex(/^pipeline:[1-9]\d*$/),
]);

// Same selection shape as a datasheet: ticked tree rows, never result ids.
export const excelPreviewSchema = z.object({
  targets: z.array(excelTargetSchema).min(1).max(2000),
  types: z.array(z.enum(excelTypes)).min(1),
});

export const excelCreateSchema = excelPreviewSchema.extend({
  media: z.enum(excelMediaLevels).default("raw"),
  // the user's label for the export: names the folder and the bell card
  name: z.string().trim().max(80).default(""),
});

// One export row as the list and the detail route hand it out.
export type ExcelExportListItem = {
  id: string;
  projectId: number;
  types: string[];
  media: string;
  name: string;
  status: string;
  phase: string;
  itemsTotal: number;
  itemsDone: number;
  packageSize: number | null;
  errors: unknown[];
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/* =========================================================
   accounts — the admin surface (travis-viewer-spec.md)
========================================================= */

// The password floor is enforced in the service, so the seed and the route
// agree on it. This only keeps nonsense out of the hasher.
export const createUserSchema = z.object({
  email: z.string().trim().email().max(200),
  name: z.string().trim().min(1).max(120),
  preset: z.enum(["Admin", "Operator", "Viewer"]),
});

export const updateUserSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  disabled: z.boolean().optional(),
});

// Self-service: a person edits their own name and password. The current
// password is always required, and an empty body is refused.
export const updateOwnAccountSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  currentPassword: z.string().min(1),
  // The spec's policy for a password a person chooses: 12 characters, letters
  // and digits. A minted one is strong by construction and skips this.
  newPassword: z
    .string()
    .min(MIN_PASSWORD_LENGTH)
    .regex(/[A-Za-z]/, "Password must contain a letter")
    .regex(/[0-9]/, "Password must contain a digit")
    .optional(),
});

// One row per tick box. A pair the grid cannot grant is refused here rather
// than stored and ignored, and a repeated pair would only trip the unique
// index into a confusing 409.
export const replacePermissionsSchema = z
  .object({
    permissions: z
      .array(
        z.object({
          action: z.enum(ACTIONS),
          subject: z.enum(SUBJECTS),
          conditions: z.record(z.string(), z.unknown()).nullish(),
        }),
      )
      .max(200),
  })
  .refine(
    (body) => body.permissions.every((tick) => isGrantable(tick.action, tick.subject)),
    { message: "one or more permissions cannot be granted" },
  )
  .refine(
    (body) =>
      new Set(body.permissions.map((tick) => `${tick.action}:${tick.subject}`)).size ===
      body.permissions.length,
    { message: "the same permission was sent twice" },
  );

// The audit read is filtered and paged. Every filter is optional; the org is
// not, and comes from the token rather than the query.
export const auditQuerySchema = z.object({
  userId: z.string().min(1).max(200).optional(),
  resourceType: z.string().min(1).max(60).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/* =========================================================
   pipeline (Eventor workbook import + event log)
   ========================================================= */

// Import names its target instead of a result id: the pipeline result is
// created on first import and reused after that.
export const pipelineTargetSchema = z
  .object({
    descriptionId: z.coerce.number().int().positive().optional(),
    partCodeId: z.coerce.number().int().positive().optional(),
  })
  .strict();

// One event row. eventType is free text on purpose: the workbook carries
// types no enum can hold ("CUSTOM REMARKS", chapters, bare remarks).
// Rename one table without changing its events.
export const pipelineSessionPatchSchema = z.object({
  sheetName: z.string().trim().min(1).max(120),
}).strict();

export const pipelineEventInputSchema = z
  .object({
    eventType: z.string().trim().min(1).max(120),
    eventAt: z.coerce.date().nullish(),
    startTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/).nullish(),
    videoTimestampSec: z.number().int().min(0).max(2147483647).nullish(),
    remarks: z.string().max(2000).optional(),
    kp: z.coerce.number().nullish(),
    easting: z.coerce.number().nullish(),
    northing: z.coerce.number().nullish(),
    comment: z.string().trim().max(2000).optional(),
    taskCode: z.string().trim().max(60).nullish(),
    cpMv: z.coerce.number().int().nullish(),
    pairId: z.number().int().positive().nullish(),
  })
  .strict();

export const pipelineEventPatchSchema = pipelineEventInputSchema.partial().strict();

// A clip registers its size up front so the ticket can pick PUT vs multipart.
export const pipelineClipCreateSchema = z
  .object({
    fileName: z.string().trim().min(1).max(300),
    contentType: z.enum(["video/mp4", "video/x-matroska", "video/quicktime", "video/webm"]),
    fileSizeBytes: z.number().int().positive(),
    kpStart: z.number().nullish(),
    kpEnd: z.number().nullish(),
  })
  .strict();

export const pipelineFinalizeClipSchema = z
  .object({
    parts: z
      .array(
        z.object({
          partNumber: z.number().int().min(1).max(10000),
          etag: z.string().min(1).max(200),
        }),
      )
      .max(10000),
  })
  .strict();

export const pipelineClipPartsSchema = z
  .object({
    partNumbers: z.array(z.number().int().min(1).max(10000)).min(1).max(50),
  })
  .strict();

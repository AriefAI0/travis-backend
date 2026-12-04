// The ONE place app identity becomes bucket+key pairs (spec: path module owns
// every leaf). flow: frozen prefix > leaf pairs; no key literal anywhere else.
// One bucket: every direct-media object lives in BUCKET_MEDIA.

import { env } from "../../config/env";

export interface Leaf {
  bucket: string;
  key: string;
}

// upload formats the app sends; the extension is never guessed from the bytes
const VIDEO_EXTENSIONS: Record<string, string> = {
  "video/mp4": "mp4",
  "video/x-matroska": "mkv",
  "video/quicktime": "mov",
};
const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export function imageExtension(contentType: string): string | null {
  return IMAGE_EXTENSIONS[contentType] ?? null;
}

export function videoExtension(contentType: string): string | null {
  return VIDEO_EXTENSIONS[contentType] ?? null;
}

// zero-padded ten-digit segment index — lexicographic order = numeric order
export function v2SegmentIndexName(index: number): string {
  return `${String(index).padStart(10, "0")}.ts`;
}

// UTC date parts of the recording start, YYYY/MM/DD: the value the ingest row
// stores in key_date. A midnight rollover never moves it.
export function mediaDatePath(startedAt: Date): string {
  const year = String(startedAt.getUTCFullYear()).padStart(4, "0");
  const month = String(startedAt.getUTCMonth() + 1).padStart(2, "0");
  const day = String(startedAt.getUTCDate()).padStart(2, "0");
  return `${year}/${month}/${day}`;
}

/* =========================================================
   READABLE MEDIA KEYS (v3)
   The ingest row freezes one directory at admission, so a
   later rename never scatters one recording across two trees.
   <projectId>-<titleSlug>-<YYYY-MM-DD>/session-<n>-<YYYY-MM-DD>-<HHMM>/<kind>
   Leaves are a fixed tail under that frozen prefix.
========================================================= */

const pad = (value: number, width: number) => String(value).padStart(width, "0");

// non-empty parts joined with a dash: a missing slug leaves no double dash
const joinParts = (parts: string[]): string =>
  parts.filter((part) => part.length > 0).join("-");

// lowercase, non-alphanumerics to dashes, first 3 words, hard cut at 24
export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .split("-")
    .filter(Boolean)
    .slice(0, 3)
    .join("-")
    .slice(0, 24)
    // a hard cut can land on a dash
    .replace(/-+$/, "");
}

// UTC day of the recording start: YYYY-MM-DD
const utcDay = (startEpoch: number): string => {
  const at = new Date(startEpoch * 1000);
  return `${pad(at.getUTCFullYear(), 4)}-${pad(at.getUTCMonth() + 1, 2)}-${pad(at.getUTCDate(), 2)}`;
};

// UTC clock of the recording start: HHMM
const utcClock = (startEpoch: number): string => {
  const at = new Date(startEpoch * 1000);
  return `${pad(at.getUTCHours(), 2)}${pad(at.getUTCMinutes(), 2)}`;
};

export interface KeyPrefixInput {
  // the project's per-org ordinal, never its primary key: folders read 1, 2, 3
  projectNumber: number;
  projectTitle: string;
  // the session's per-project ordinal
  displayNumber: number;
  // recording start, epoch SECONDS, frozen at admission
  startEpoch: number;
}

// <projectNumber>-<titleSlug>-<YYYY-MM-DD>: the project folder carries the date
const projectFolder = (input: KeyPrefixInput): string =>
  joinParts([String(input.projectNumber), slugify(input.projectTitle), utcDay(input.startEpoch)]);

// session-<displayNumber>-<YYYY-MM-DD>-<HHMM>
const sessionFolder = (input: KeyPrefixInput): string =>
  joinParts([
    "session",
    String(input.displayNumber),
    utcDay(input.startEpoch),
    utcClock(input.startEpoch),
  ]);

// admission is 1:1, so a session holds exactly one master
export function buildMasterKeyPrefix(input: KeyPrefixInput): string {
  return `${projectFolder(input)}/${sessionFolder(input)}/master-video`;
}

export interface ClipFolderInput {
  // the RESULT's per-session ordinal: one result folder groups every take of
  // that result, beside the result's own evidence folder
  resultNumber: number;
  itemLabel: string;
  inspectionType: string;
}

// <resultNumber>-<itemSlug>-<inspection>: the folder names its own inspection
const clipFolder = (clip: ClipFolderInput): string =>
  joinParts([String(clip.resultNumber), slugify(clip.itemLabel), clip.inspectionType.toLowerCase()]);

export interface ClipKeyPrefixInput extends KeyPrefixInput, ClipFolderInput {
  // The clip ROW id: one row per admission, so a restart inside the same result
  // gets its own object-key space. Without it the second take would PUT over
  // the first take's segments — every ingest numbers segments from 0, and the
  // replay guard is per ingest, not per key.
  clipId: number;
}

// same session root as the master, then the clip's result folder, then the take
export function buildClipKeyPrefix(input: ClipKeyPrefixInput): string {
  return `${projectFolder(input)}/${sessionFolder(input)}/clips/${clipFolder(input)}/clip-${input.clipId}`;
}

// where an evidence image lives, frozen on its own row at ticket time
export const EVIDENCE_FOLDER = "evidence-img";

export interface ResultEvidenceStemInput extends KeyPrefixInput {
  resultNumber: number;
  itemLabel: string;
  // present when the result has a clip: the image then sits beside it
  clip?: ClipFolderInput;
}

// flow: project + session root > clip folder when a clip exists, else a results
// folder. The two homes are both valid and both frozen, so a read never breaks.
export function resultEvidenceStem(input: ResultEvidenceStemInput): string {
  const root = `${projectFolder(input)}/${sessionFolder(input)}`;
  if (input.clip) {
    return `${root}/clips/${clipFolder(input.clip)}/${EVIDENCE_FOLDER}`;
  }
  const results = joinParts([String(input.resultNumber), slugify(input.itemLabel)]);
  return `${root}/results/${results}/${EVIDENCE_FOLDER}`;
}

// folder for a restricted-access mark's evidence, under the project alone
export const RA_FOLDER = "ra";

export interface RaEvidenceStemInput {
  projectNumber: number;
  projectTitle: string;
  // an RA mark has no session, so the project folder carries the mark's own date
  markedAt: Date;
  itemLabel: string;
}

// RA evidence hangs off the project folder: no session and no clip to sit beside.
// The mark's date fixes the folder; the image row freezes the stem at ticket time.
export function raEvidenceStem(input: RaEvidenceStemInput): string {
  const root = projectFolder({
    projectNumber: input.projectNumber,
    projectTitle: input.projectTitle,
    displayNumber: 0,
    startEpoch: Math.floor(input.markedAt.getTime() / 1000),
  });

  return `${root}/${RA_FOLDER}/${slugify(input.itemLabel)}/${EVIDENCE_FOLDER}`;
}

// folder for one uploaded result, under the project alone — no session exists
export const UPLOADED_FOLDER = "upload";

export interface UploadedResultStemInput {
  projectNumber: number;
  projectTitle: string;
  // an uploaded result has no session, so the project folder carries its date
  uploadedAt: Date;
  resultId: number;
  itemLabel: string;
}

// one folder per result: two uploads of the same item never share a stem
export function uploadedResultStem(input: UploadedResultStemInput): string {
  const root = projectFolder({
    projectNumber: input.projectNumber,
    projectTitle: input.projectTitle,
    displayNumber: 0,
    startEpoch: Math.floor(input.uploadedAt.getTime() / 1000),
  });

  const folder = `${UPLOADED_FOLDER}-${input.resultId}`;
  const slug = slugify(input.itemLabel);
  return slug ? `${root}/${folder}/${slug}` : `${root}/${folder}`;
}

// evidence images hang under the uploaded result, same tail as RA
export function uploadedEvidenceStem(input: UploadedResultStemInput): string {
  return `${uploadedResultStem(input)}/${EVIDENCE_FOLDER}`;
}

export interface UploadedClipLeafInput extends UploadedResultStemInput {
  clipId: number;
  contentType: string;
}

// whole-file leaf beside the result's evidence; unknown types stay unreachable
// object key for an uploaded clip, from the stem its row already holds
export function uploadedClipObjectKey(
  storageStem: string,
  clipId: number,
  contentType: string,
): string | null {
  const ext = videoExtension(contentType);
  return ext ? `${storageStem}/clip-${clipId}.${ext}` : null;
}

export function uploadedClipLeaf(input: UploadedClipLeafInput): Leaf | null {
  const key = uploadedClipObjectKey(
    uploadedResultStem(input),
    input.clipId,
    input.contentType,
  );
  return key ? { bucket: env.BUCKET_MEDIA, key } : null;
}

export interface PipelineClipLeafInput {
  projectNumber: number;
  projectTitle: string;
  uploadedAt: Date;
  resultId: number;
  sheetName: string;
  clipId: number;
  contentType: string;
}

// pipeline event log: one folder per (result, sheet), never per result clip
// flow: project > pipeline-clip-<resultId>-<sheet> > clip-<id>.<ext>
export function pipelineClipStem(
  input: Omit<PipelineClipLeafInput, "clipId" | "contentType">,
): string {
  const root = projectFolder({
    projectNumber: input.projectNumber,
    projectTitle: input.projectTitle,
    displayNumber: 0,
    startEpoch: Math.floor(input.uploadedAt.getTime() / 1000),
  });

  const folder = `pipeline-clip-${input.resultId}`;
  const sheet = slugify(input.sheetName);
  return sheet ? `${root}/${folder}-${sheet}` : `${root}/${folder}`;
}

// object key for a pipeline clip, from the stem its row already holds
export function pipelineClipObjectKey(
  stem: string,
  clipId: number,
  contentType: string,
): string | null {
  const ext = videoExtension(contentType);
  return ext ? `${stem}/clip-${clipId}.${ext}` : null;
}

// poster frame next to the clip it came from; one folder holds video + still
// flow: stem + clip > <stem>/clip-<id>-poster.jpg > minted as thumbnailUrl
export function pipelineClipPosterKey(stem: string, clipId: number): string {
  return `${stem}/clip-${clipId}-poster.jpg`;
}

export function pipelineClipLeaf(input: PipelineClipLeafInput): Leaf | null {
  const key = pipelineClipObjectKey(
    pipelineClipStem(input),
    input.clipId,
    input.contentType,
  );
  return key ? { bucket: env.BUCKET_MEDIA, key } : null;
}

// raw and annotated twins of one image, minted from a stored stem.
// A readable stem names the file by its id. A legacy numeric stem keeps the
// names already on disk, so every image uploaded before this change resolves.
export function imageEvidenceLeaves(
  stem: string,
  imageId: number,
  contentType: string,
): { raw: Leaf; annotated: Leaf } {
  const ext = imageExtension(contentType) ?? "png";
  const readable = stem.endsWith(`/${EVIDENCE_FOLDER}`);
  return {
    raw: {
      bucket: env.BUCKET_MEDIA,
      key: readable ? `${stem}/${imageId}.${ext}` : `${stem}/img_${imageId}_raw.${ext}`,
    },
    annotated: {
      bucket: env.BUCKET_MEDIA,
      key: readable
        ? `${stem}/${imageId}-annotated.${ext}`
        : `${stem}/img_${imageId}_annotated.${ext}`,
    },
  };
}

// one leaf under a frozen prefix; every direct-media object lives in the media bucket
const mediaLeafV2 = (keyPrefix: string, leaf: string): Leaf => ({
  bucket: env.BUCKET_MEDIA,
  key: `${keyPrefix}/${leaf}`,
});

// one sealed TS segment; master and clip share this tail
export function segmentLeafV2(keyPrefix: string, sequence: number): Leaf {
  return mediaLeafV2(keyPrefix, `segments/${v2SegmentIndexName(sequence)}`);
}

// poster frame, written after the master closes
export function posterLeafV2(keyPrefix: string): Leaf {
  return mediaLeafV2(keyPrefix, "thumbnail.jpg");
}

// filmstrip still; 9-digit ms padding keeps lexicographic order = time order
export function filmstripLeafV2(keyPrefix: string, timestampMs: number): Leaf {
  return mediaLeafV2(keyPrefix, `timeline/${pad(timestampMs, 9)}.jpg`);
}

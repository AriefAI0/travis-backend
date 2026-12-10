// Merge a clip's stored segments into one .mkv.
//
// The segment set is the one playback serves: the playable ingest, its frozen
// final sequence, then the contiguous prefix. Every fetched segment is checked
// against its stored sha256 and size, so a truncated GET never reaches ffmpeg.
// The ladder falls back one step at a time and never reports a silent failure.
// flow: ingest > segments > cache > fetch > stream copy > encode > store

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rm, stat, statfs } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import path from "node:path";

import { env } from "../../../config/env";
import { runFfmpegBounded, probeDurationSeconds } from "../../../lib/ffmpeg";
import { log } from "../../../lib/logger";
import { minio } from "../../../lib/minio_storage/clients";
import {
  findPlayableIngestRecord,
  listIngestSegmentRecords,
} from "../../../db/repositories/recording-ingest.repository";
import {
  dropClipCache,
  findClipCacheHit,
  storeClipCache,
} from "../../../db/services/clip-cache.service";
import {
  buildPlaylist,
  contiguousPrefix,
  targetDurationSeconds,
} from "../../playback-stream/hls";

// A clip merge is bounded by its own length. Copy is mostly I/O after the hls
// demuxer; encode is CPU-bound and gets a generous ceiling so a 3-hour clip
// finishes on a slow host. The stall watchdog kills a wedged run long before
// either ceiling matters.
const COPY_TIMEOUT_PER_MINUTE_MS = 15_000;
const ENCODE_TIMEOUT_PER_MINUTE_MS = 90_000;
const COPY_MIN_TIMEOUT_MS = 300_000;
const ENCODE_MIN_TIMEOUT_MS = 600_000;
const STALL_TIMEOUT_MS = 120_000;

// Fetch retries: 1 s, 4 s, 16 s. A late segment is usually a flushing writer.
const RETRY_DELAYS_MS = [1_000, 4_000, 16_000];

// Room left on the scratch volume beyond the clip's own bytes.
const SPACE_MARGIN_BYTES = 256 * 1024 * 1024;

// The gate: duration within 2% of the summed segment durations, with a floor
// so AAC priming drift (~45ms per discontinuity) cannot fail short clips.
const DURATION_TOLERANCE = 0.02;
const DURATION_FLOOR_SEC = 0.5;

export type RemuxStatus = "ok" | "partial" | "skipped" | "failed";

export type RemuxResult = {
  status: RemuxStatus;
  // the stored .mkv, when one was produced
  key: string | null;
  localFile: string | null;
  sizeBytes: number;
  durationMs: number;
  // the ladder step that produced the file, for the log
  step: "cache" | "copy" | "encode" | null;
  error: string | null;
};

export type RemuxSegment = {
  sequence: number;
  objectKey: string;
  checksumSha256: string | null;
  sizeBytes: number | null;
  durationMs: number;
  discontinuity: boolean;
};

export type RemuxDeps = {
  pickIngest: (clipId: number) => ReturnType<typeof findPlayableIngestRecord>;
  listSegments: (ingestId: number, upTo: number | null) => Promise<RemuxSegment[]>;
  fetchSegment: (objectKey: string, destination: string) => Promise<void>;
  runFfmpeg: typeof runFfmpegBounded;
  probeDuration: (file: string) => Promise<number | null>;
  freeBytes: (directory: string) => Promise<number>;
  cacheHit: typeof findClipCacheHit;
  cacheStore: typeof storeClipCache;
  cacheDrop: typeof dropClipCache;
  putObject: (key: string, file: string) => Promise<void>;
};

const defaultDeps: RemuxDeps = {
  pickIngest: (clipId) => findPlayableIngestRecord({ kind: "clip", id: clipId }),
  listSegments: async (ingestId, upTo) =>
    (await listIngestSegmentRecords(ingestId, upTo)).map((row) => ({
      sequence: row.sequence,
      objectKey: row.objectKey,
      checksumSha256: row.checksumSha256,
      sizeBytes: row.sizeBytes,
      durationMs: row.durationMs,
      discontinuity: row.discontinuity,
    })),
  fetchSegment: async (objectKey, destination) => {
    const stream = await minio.getObject(env.BUCKET_MEDIA, objectKey);
    await pipeline(stream, createWriteStream(destination));
  },
  runFfmpeg: runFfmpegBounded,
  probeDuration: (file) => probeDurationSeconds(file),
  freeBytes: async (directory) => {
    const info = await statfs(directory);
    return info.bavail * info.bsize;
  },
  cacheHit: findClipCacheHit,
  cacheStore: storeClipCache,
  cacheDrop: dropClipCache,
  putObject: async (key, file) => {
    const size = (await stat(file)).size;
    await minio.putObject(env.BUCKET_MEDIA, key, createReadStream(file), size, {
      "Content-Type": "video/x-matroska",
    });
  },
};

// The tests swap these; production and the suite read the same shape.
export const remuxDeps: RemuxDeps = { ...defaultDeps };
export const resetRemuxDeps = () => Object.assign(remuxDeps, defaultDeps);

const timeoutFor = (durationMs: number, perMinuteMs: number, minMs: number) =>
  Math.max(minMs, Math.ceil((durationMs / 60_000) * perMinuteMs));

// Hash the segment without buffering it.
const sha256Of = async (file: string) => {
  const hash = createHash("sha256");
  for await (const chunk of Bun.file(file).stream()) hash.update(chunk);
  return hash.digest("hex");
};

// flow: fetch > sha256 + size check > retry on mismatch > drop on final failure
const fetchWithCheck = async (
  segment: RemuxSegment,
  destination: string,
  deps: RemuxDeps,
): Promise<boolean> => {
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      await deps.fetchSegment(segment.objectKey, destination);
      const size = (await stat(destination)).size;
      if (segment.sizeBytes !== null && size !== segment.sizeBytes) {
        throw new Error(`size ${size} != ${segment.sizeBytes}`);
      }
      if (segment.checksumSha256) {
        const digest = await sha256Of(destination);
        if (digest !== segment.checksumSha256) throw new Error("sha256 mismatch");
      }
      return true;
    } catch (error) {
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined) {
        log.warn("segment fetch failed for good", { sequence: segment.sequence, err: String(error) });
        await rm(destination, { force: true });
        return false;
      }
      await Bun.sleep(delay);
    }
  }
  return false;
};

// Remux the local VOD playlist through the hls demuxer. Progress is measured
// in muxed time; the stall watchdog resets only on advancing out_time so a
// wedged encoder dies in STALL_TIMEOUT_MS instead of burning the hard ceiling.
const runRemux = async (
  playlistFile: string,
  target: string,
  durationMs: number,
  deps: RemuxDeps,
  encode: boolean,
  signal?: AbortSignal,
  onProgress?: (percent: number) => void | Promise<void>,
) => {
  const [start, end] = encode ? [80, 94] : [50, 80];
  const codecs = encode
    ? ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac"]
    : ["-c", "copy"];
  let progress = Promise.resolve();
  let latest = start;
  let lastOutTimeUs = -1;
  return deps.runFfmpeg(
    env.FFMPEG_PATH,
    ["-y", "-v", "warning", "-nostats", "-fflags", "+genpts",
      "-allowed_extensions", "ALL", "-i", playlistFile,
      "-avoid_negative_ts", "make_zero", ...codecs, "-progress", "pipe:1", target],
    timeoutFor(
      durationMs,
      encode ? ENCODE_TIMEOUT_PER_MINUTE_MS : COPY_TIMEOUT_PER_MINUTE_MS,
      encode ? ENCODE_MIN_TIMEOUT_MS : COPY_MIN_TIMEOUT_MS,
    ),
    {
      signal,
      stallTimeoutMs: STALL_TIMEOUT_MS,
      isActivity: (line) => {
        if (line === "progress=end") return true;
        const match = /^out_time_(?:ms|us)=(\d+)$/.exec(line);
        if (!match) return false;
        const value = Number(match[1]);
        if (value <= lastOutTimeUs) return false;
        lastOutTimeUs = value;
        return true;
      },
      onStdout: (line) => {
        const match = /^out_time_(?:ms|us)=(\d+)$/.exec(line);
        if (!onProgress || !match || durationMs <= 0) return;
        const value = Math.floor(start + Math.min(1, Number(match[1]) / 1000 / durationMs) * (end - start));
        if (value <= latest) return;
        latest = value;
        progress = progress.then(() => onProgress(value)).catch((error) => {
          log.warn("clip progress write failed", { err: String(error) });
        });
      },
    },
  ).finally(() => progress);
};

// Check the container duration against the segment sum. AAC priming at a
// discontinuity adds up to ~45ms per boundary, so the tolerance never drops
// below DURATION_FLOOR_SEC.
const passesGate = async (file: string, expectedMs: number, deps: RemuxDeps) => {
  const duration = await deps.probeDuration(file);
  if (duration === null) return { ok: false, durationMs: 0, reason: "probe returned null" };
  const expected = expectedMs / 1000;
  const tolerance = Math.max(expected * DURATION_TOLERANCE, DURATION_FLOOR_SEC);
  const within = expected === 0 || Math.abs(duration - expected) <= tolerance;
  return {
    ok: within,
    durationMs: Math.round(duration * 1000),
    reason: within ? null : `duration ${duration.toFixed(3)}s vs expected ${expected.toFixed(3)}s`,
  };
};

const empty = (status: RemuxStatus, error: string | null = null): RemuxResult => ({
  status,
  key: null,
  localFile: null,
  sizeBytes: 0,
  durationMs: 0,
  step: null,
  error,
});

// flow: cache > space > fetch > copy > gate > encode > store
export const mergeClip = async (
  clipId: number,
  scratchRoot: string,
  options: {
    signal?: AbortSignal;
    deps?: RemuxDeps;
    onProgress?: (percent: number) => void | Promise<void>;
  } = {},
): Promise<RemuxResult> => {
  const deps = options.deps ?? remuxDeps;
  const signal = options.signal;

  const ingest = await deps.pickIngest(clipId);
  if (!ingest) return empty("skipped", "no ingest");

  // closed: stop at the frozen final sequence. open: prefix only, partial.
  const open = ingest.closedAt === null;
  const upTo = open ? null : (ingest.finalSequence ?? -1);
  const rows = await deps.listSegments(ingest.ingestId, upTo);
  // the same prefix rule playback applies, keeping this row's own fields
  const inPrefix = new Set(contiguousPrefix(rows).map((row) => row.sequence));
  const segments = rows.filter((row) => inPrefix.has(row.sequence));
  if (segments.length === 0) return empty("skipped", "no segments");

  const gapped = !open && segments.length < rows.length;
  const durationMs = segments.reduce((sum, segment) => sum + segment.durationMs, 0);

  // a closed, whole ingest may already have a merged file
  const cached = await deps.cacheHit(ingest.ingestId, segments.length);
  if (cached) {
    return {
      status: "ok",
      key: cached.key,
      localFile: null,
      sizeBytes: cached.sizeBytes,
      durationMs,
      step: "cache",
      error: null,
    };
  }

  const directory = path.join(scratchRoot, `clip-${clipId}-${Date.now()}`);
  await mkdir(directory, { recursive: true });

  try {
    const needed = segments.reduce((sum, segment) => sum + (segment.sizeBytes ?? 0), 0);
    if (needed > 0 && (await deps.freeBytes(scratchRoot)) < needed * 2 + SPACE_MARGIN_BYTES) {
      return empty("failed", "not enough scratch space");
    }

    const files: string[] = [];
    for (const [index, segment] of segments.entries()) {
      if (signal?.aborted) throw Object.assign(new Error("merge aborted"), { name: "AbortError" });
      // name by sequence so buildPlaylist's segmentUri(sequence) resolves
      const destination = path.join(directory, `${String(segment.sequence).padStart(5, "0")}.ts`);
      if (!(await fetchWithCheck(segment, destination, deps))) {
        // a hole in the middle is a partial clip; nothing past it is playable
        return empty("partial", `segment ${segment.sequence} never arrived`);
      }
      files.push(destination);
      await options.onProgress?.(((index + 1) / segments.length) * 50);
    }

    const target = path.join(directory, "clip.mkv");
    const playlistFile = path.join(directory, "index.m3u8");
    // closed: true even for an open ingest: a local EVENT playlist would make
    // the hls demuxer wait for segments that never arrive
    await Bun.write(playlistFile, buildPlaylist(
      {
        segments: segments.map((segment, index) => ({
          sequence: segment.sequence,
          durationMs: segment.durationMs,
          // a leading discontinuity before segment 0 is meaningless
          discontinuity: index > 0 && segment.discontinuity,
        })),
        closed: true,
        mediaSequence: 0,
        targetDurationSeconds: targetDurationSeconds(segments),
      },
      (sequence) => `${String(sequence).padStart(5, "0")}.ts`,
    ));

    // The Matroska muxer emits a benign Non-monotonic DTS warning on AAC audio
    // at a discontinuity boundary; only a clean clip treats it as a hard fail.
    const hasDiscontinuity = segments.some((segment, index) => index > 0 && segment.discontinuity);

    let step: RemuxResult["step"] = "copy";
    let gated = { ok: false, durationMs: 0, reason: null as string | null };
    try {
      const copied = await runRemux(playlistFile, target, durationMs, deps, false, signal, options.onProgress);
      if (copied.nonMonotonous) {
        log.warn("clip copy reported non-monotonic DTS", { clipId, hasDiscontinuity });
      }
      gated = await passesGate(target, durationMs, deps);
      if (!gated.ok || (copied.nonMonotonous && !hasDiscontinuity)) {
        log.warn("clip copy failed gate", {
          clipId,
          nonMonotonous: copied.nonMonotonous,
          hasDiscontinuity,
          reason: gated.reason ?? "nonMonotonous on continuous clip",
        });
        gated = { ...gated, ok: false };
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      log.warn("clip stream copy failed", { clipId, err: String(error) });
    }

    // Re-encode if stream copy cannot pass the gate.
    if (!gated.ok) {
      await options.onProgress?.(80);
      const encoded = await runRemux(playlistFile, target, durationMs, deps, true, signal, options.onProgress);
      step = "encode";
      gated = await passesGate(target, durationMs, deps);
      if (!gated.ok || encoded.nonMonotonous) {
        log.warn("clip encode failed gate", {
          clipId,
          nonMonotonous: encoded.nonMonotonous,
          reason: gated.reason ?? "nonMonotonous",
        });
        if (!gated.ok || encoded.nonMonotonous) gated = { ...gated, ok: false };
      }
    }

    if (!gated.ok) return empty("failed", "no ladder step produced a playable file");

    await options.onProgress?.(95);
    const sizeBytes = (await stat(target)).size;
    const key = `${ingest.keyPrefix}/exports/merged-${segments.length}.mkv`;
    await deps.putObject(key, target);
    await options.onProgress?.(99);

    // an open or gapped ingest is not a whole clip, so it never enters the cache
    if (!open && !gapped) {
      await deps.cacheStore({
        ingestId: ingest.ingestId,
        segmentCount: segments.length,
        objectKey: key,
        sizeBytes,
      });
    }

    return {
      status: open || gapped ? "partial" : "ok",
      key,
      localFile: target,
      sizeBytes,
      durationMs: gated.durationMs,
      step,
      error: open ? "ingest still open" : gapped ? "segments missing" : null,
    };
  } catch (error) {
    await deps.cacheDrop(ingest.ingestId).catch(() => {});
    return empty("failed", String(error).slice(-2_000));
  }
};

// Scratch cleanup: a finished merge leaves nothing behind but the file it ships.
export const clearClipScratch = async (directory: string) => {
  const entries = await readdir(directory).catch(() => [] as string[]);
  await Promise.all(entries.map((entry) => rm(path.join(directory, entry), { recursive: true, force: true })));
};

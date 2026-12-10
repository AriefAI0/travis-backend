// One bounded runner for every ffmpeg and ffprobe call in the server.
//
// A hung encoder is killed, never waited on. stdout comes back because ffprobe
// writes its answer there. stderr keeps only a tail for error text, but the
// discontinuity marker is read from every chunk, because an early warning falls
// out of the tail long before the process ends.
// flow: spawn > collect stdout + stderr tail + marker > kill at deadline or abort

import { spawn } from "node:child_process";

import { env } from "../config/env";

// Enough for a probe answer or a short log; never a decoded stream.
const STDOUT_CAP = 256 * 1024;
const STDERR_TAIL = 2_000;

export type FfmpegResult = {
  stdout: string;
  // true when ffmpeg reported a timestamp that went backwards
  nonMonotonous: boolean;
};

export type FfmpegOptions = {
  // aborts the run: the process is killed and the promise rejects
  signal?: AbortSignal;
  onStdout?: (line: string) => void;
  // kills the run after this much silence; resets on activity
  stallTimeoutMs?: number;
  // decides which stdout line counts as activity; default any chunk
  isActivity?: (line: string) => boolean;
};

const abortError = () => Object.assign(new Error("ffmpeg run aborted"), { name: "AbortError" });

// flow: spawn > bounded reads > settle once on exit, timeout, abort, or error
export const runFfmpegBounded = (
  command: string,
  args: string[],
  timeoutMs: number,
  options: FfmpegOptions = {},
): Promise<FfmpegResult> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stdoutPending = "";
    let stderr = "";
    let nonMonotonous = false;
    let settled = false;

    const settle = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(stallTimer);
      options.signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve({ stdout, nonMonotonous });
    };

    const kill = (reason: Error) => {
      child.kill("SIGKILL");
      settle(reason);
    };

    const timer = setTimeout(
      () => kill(new Error(`${command} exceeded ${timeoutMs}ms and was killed`)),
      timeoutMs,
    );

    // stall watchdog: only armed when the caller asks for one
    let stallTimer: ReturnType<typeof setTimeout>;
    const armStall = () => {
      if (!options.stallTimeoutMs) return;
      clearTimeout(stallTimer);
      stallTimer = setTimeout(
        () => kill(new Error(`${command} stalled: no activity for ${options.stallTimeoutMs}ms and was killed`)),
        options.stallTimeoutMs,
      );
    };
    armStall();

    // an abort is a normal outcome for a cancelled export, not a fault
    const onAbort = () => kill(abortError());
    if (options.signal?.aborted) {
      onAbort();
      return;
    }
    options.signal?.addEventListener("abort", onAbort);

    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      if (settled) return;
      stdout += text.slice(0, STDOUT_CAP - stdout.length);
      // no line callback: any chunk still counts as activity
      if (!options.onStdout && !options.isActivity) {
        armStall();
        return;
      }
      const lines = (stdoutPending + text).split(/\r?\n/);
      stdoutPending = (lines.pop() ?? "").slice(-STDERR_TAIL);
      for (const line of lines) {
        if (options.isActivity ? options.isActivity(line) : true) armStall();
        options.onStdout?.(line);
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      if (/Non-monoton(?:ous|ic) DTS/i.test(stderr.slice(-32) + text)) nonMonotonous = true;
      stderr = (stderr + text).slice(-STDERR_TAIL);
    });

    child.on("error", (error) => settle(error));
    child.on("close", (code) => {
      if (!settled && stdoutPending) {
        if (options.isActivity ? options.isActivity(stdoutPending) : true) armStall();
        options.onStdout?.(stdoutPending);
      }
      code === 0 ? settle() : settle(new Error(`${command} exited ${code}: ${stderr}`));
    });
  });

// The probe answer on stdout, trimmed. Same bounds as the encoder runner.
export const runFfprobe = async (args: string[], timeoutMs: number, options?: FfmpegOptions) => {
  const result = await runFfmpegBounded(env.FFPROBE_PATH, args, timeoutMs, options);
  return result.stdout.trim();
};

// Duration in seconds, or null when the file cannot be read.
export const probeDurationSeconds = async (file: string, timeoutMs = 30_000) => {
  try {
    const answer = await runFfprobe(
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file],
      timeoutMs,
    );
    const seconds = Number(answer);
    return Number.isFinite(seconds) ? seconds : null;
  } catch {
    return null;
  }
};

// A probe answer reduced to what a clip row needs.
export type VideoProbe = {
  durationSec: number;
  videoCodec: string | null;
  container: string | null;
};

// A failed probe keeps the tail for the log; the route turns it into 409.
export class VideoProbeError extends Error {
  constructor(
    message: string,
    readonly detail: string | null = null,
  ) {
    super(message);
    this.name = "VideoProbeError";
  }
}

// flow: dict > streams > first video > finite duration > reduced answer
export const parseVideoProbe = (raw: string): VideoProbe => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new VideoProbeError("ffprobe returned invalid json", raw.slice(-2000));
  }

  const body = parsed as {
    format?: { duration?: string; format_name?: string };
    streams?: Array<{ codec_type?: string; codec_name?: string }>;
  };
  const video = (body.streams ?? []).find((stream) => stream.codec_type === "video");
  if (!video) throw new VideoProbeError("no video stream", raw.slice(-2000));

  const durationSec = Number(body.format?.duration);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new VideoProbeError("invalid duration", raw.slice(-2000));
  }

  return {
    durationSec,
    videoCodec: typeof video.codec_name === "string" ? video.codec_name : null,
    container: typeof body.format?.format_name === "string" ? body.format.format_name : null,
  };
};

// Probes a presigned GET url so the server never downloads the whole file.
export const probeUploadedVideo = async (url: string, timeoutMs = 30_000): Promise<VideoProbe> => {
  let raw: string;
  try {
    raw = await runFfprobe(
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration,format_name:stream=codec_type,codec_name",
        "-of",
        "json",
        url,
      ],
      timeoutMs,
    );
  } catch (error) {
    // the runner's message already carries the stderr tail
    throw new VideoProbeError(
      "ffprobe could not read the uploaded file",
      error instanceof Error ? error.message : null,
    );
  }

  return parseVideoProbe(raw);
};

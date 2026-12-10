import { describe, expect, it } from "bun:test";

import { parseVideoProbe, runFfmpegBounded, VideoProbeError } from "../../src/lib/ffmpeg";

// the runner is command-agnostic, so a node one-liner stands in for ffmpeg
const node = (script: string): [string, string[]] => [process.execPath, ["-e", script]];

describe("runFfmpegBounded", () => {
  it("returns stdout, where ffprobe writes its answer", async () => {
    const [command, args] = node("process.stdout.write('12.5\\n'); process.exit(0)");

    const result = await runFfmpegBounded(command, args, 5_000);

    expect(result).toEqual({ stdout: "12.5\n", nonMonotonous: false });
  });

  it("flags a non-monotonous DTS warning that falls out of the stderr tail", async () => {
    // the marker goes first, then enough noise to push it past the 2000-char tail
    const [command, args] = node(
      "process.stderr.write('Non-monotonous DTS in output stream 0:0\\n');" +
        "process.stderr.write('x'.repeat(4000)); process.exit(0)",
    );

    const result = await runFfmpegBounded(command, args, 5_000);

    expect(result.nonMonotonous).toBe(true);
  });

  it("emits complete stdout lines and the final partial line", async () => {
    const [command, args] = node("process.stdout.write('out_time_us=1000\\r\\nprogress=end')");
    const lines: string[] = [];

    await runFfmpegBounded(command, args, 5_000, { onStdout: (line) => lines.push(line) });

    expect(lines).toEqual(["out_time_us=1000", "progress=end"]);
  });

  it("keeps the exit code and the stderr tail in the error", async () => {
    const [command, args] = node("console.error('bad frame'); process.exit(3)");

    await expect(runFfmpegBounded(command, args, 5_000)).rejects.toThrow(/exited 3: .*bad frame/);
  });

  it("kills a hung run at the deadline", async () => {
    const [command, args] = node("setTimeout(() => {}, 60_000)");

    await expect(runFfmpegBounded(command, args, 200)).rejects.toThrow(/exceeded 200ms/);
  });

  it("kills the run when its signal aborts", async () => {
    const controller = new AbortController();
    const [command, args] = node("setTimeout(() => {}, 60_000)");

    const run = runFfmpegBounded(command, args, 60_000, { signal: controller.signal });
    setTimeout(() => controller.abort(), 50);

    await expect(run).rejects.toMatchObject({ name: "AbortError" });
  });

  it("survives past stallTimeoutMs while activity keeps arriving", async () => {
    // one tick every 80ms, 6 ticks total (480ms) with a 150ms stall budget
    const [command, args] = node(
      "let i = 0;" +
        "const t = setInterval(() => { console.log('out_time_us=' + (++i * 1000));" +
        " if (i >= 6) { clearInterval(t); process.exit(0); } }, 80)",
    );

    const result = await runFfmpegBounded(command, args, 5_000, { stallTimeoutMs: 150 });

    expect(result.stdout).toContain("out_time_us=6000");
  });

  it("kills a silent process after stallTimeoutMs", async () => {
    const [command, args] = node("setTimeout(() => {}, 60_000)");

    await expect(
      runFfmpegBounded(command, args, 60_000, { stallTimeoutMs: 150 }),
    ).rejects.toThrow(/stalled: no activity for 150ms/);
  });

  it("kills a process that keeps emitting non-activity lines", async () => {
    // out_time_us stuck at 0: isActivity rejects every tick
    const [command, args] = node(
      "const t = setInterval(() => console.log('out_time_us=0'), 50); setTimeout(() => clearInterval(t), 60_000)",
    );
    let last = -1;

    await expect(
      runFfmpegBounded(command, args, 60_000, {
        stallTimeoutMs: 200,
        isActivity: (line) => {
          const match = /^out_time_us=(\d+)$/.exec(line);
          if (!match) return false;
          const value = Number(match[1]);
          if (value <= last) return false;
          last = value;
          return true;
        },
      }),
    ).rejects.toThrow(/stalled: no activity for 200ms/);
  });

  it("timeoutMs still kills a process that keeps emitting activity", async () => {
    const [command, args] = node(
      "const t = setInterval(() => console.log('out_time_us=' + Date.now()), 30); setTimeout(() => clearInterval(t), 60_000)",
    );

    await expect(
      runFfmpegBounded(command, args, 300, { stallTimeoutMs: 5_000 }),
    ).rejects.toThrow(/exceeded 300ms/);
  });
});

describe("parseVideoProbe", () => {
  it("reduces a video answer to duration, codec, and container", () => {
    const raw = JSON.stringify({
      format: { duration: "12.5", format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
      streams: [{ codec_type: "audio", codec_name: "aac" }, { codec_type: "video", codec_name: "h264" }],
    });

    expect(parseVideoProbe(raw)).toEqual({
      durationSec: 12.5,
      videoCodec: "h264",
      container: "mov,mp4,m4a,3gp,3g2,mj2",
    });
  });

  it("rejects a file without a video stream", () => {
    const raw = JSON.stringify({ format: { duration: "3" }, streams: [{ codec_type: "audio" }] });
    expect(() => parseVideoProbe(raw)).toThrow(VideoProbeError);
  });

  it("rejects a non-positive duration", () => {
    const raw = JSON.stringify({ format: { duration: "0" }, streams: [{ codec_type: "video" }] });
    expect(() => parseVideoProbe(raw)).toThrow(VideoProbeError);
  });

  it("carries the raw tail for a corrupt answer", () => {
    expect(() => parseVideoProbe("not json")).toThrow(VideoProbeError);
  });
});

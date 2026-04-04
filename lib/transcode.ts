/**
 * Video transcoding for Instagram/TikTok compatibility.
 *
 * Strategy (memory-friendly):
 * 1. First try remux-only: copy streams + move moov atom to front (faststart).
 *    This uses almost no RAM and handles most already-H.264 uploads.
 * 2. If remux fails (non-H.264 input), fall back to lightweight re-encode
 *    with constrained memory settings.
 */
import ffmpeg from "fluent-ffmpeg";
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";
import { createWriteStream, createReadStream, unlinkSync, existsSync, mkdirSync } from "fs";
import { join } from "path";
import { randomBytes } from "crypto";

ffmpeg.setFfmpegPath(ffmpegInstaller.path);

const TMP_DIR = "/tmp/rippleugc-transcode";

// Ensure tmp dir exists
if (!existsSync(TMP_DIR)) {
  mkdirSync(TMP_DIR, { recursive: true });
}

async function downloadToFile(url: string, dest: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to download video: ${response.status}`);

  const fileStream = createWriteStream(dest);
  const reader = response.body?.getReader();
  if (!reader) throw new Error("No response body");

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    fileStream.write(Buffer.from(value));
  }
  fileStream.end();
  await new Promise<void>((resolve) => fileStream.on("finish", () => resolve()));
}

async function readFileToBuffer(path: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const readStream = createReadStream(path);
  for await (const chunk of readStream) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function runFfmpeg(inputPath: string, outputPath: string, options: {
  videoCodec: string;
  audioCodec: string;
  extraOptions: string[];
}): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    ffmpeg(inputPath)
      .videoCodec(options.videoCodec)
      .audioCodec(options.audioCodec)
      .format("mp4")
      .outputOptions(options.extraOptions)
      .on("start", (cmd) => console.log("[transcode] ffmpeg:", cmd))
      .on("end", () => resolve())
      .on("error", (err) => reject(err))
      .save(outputPath);
  });
}

/**
 * Download a video from a URL, prepare for Instagram/TikTok publishing,
 * and return the result as a Buffer.
 */
export async function transcodeForPublishing(videoUrl: string): Promise<{
  buffer: Buffer;
  mimeType: string;
}> {
  const id = randomBytes(8).toString("hex");
  const inputPath = join(TMP_DIR, `input-${id}`);
  const outputPath = join(TMP_DIR, `output-${id}.mp4`);

  try {
    // Download video to temp file
    console.log("[transcode] Downloading video...");
    await downloadToFile(videoUrl, inputPath);
    console.log("[transcode] Downloaded to", inputPath);

    // Step 1: Try remux only (copy streams, just fix container + moov atom)
    // This is nearly instant and uses almost no memory
    console.log("[transcode] Attempting remux (copy streams + faststart)...");
    try {
      await runFfmpeg(inputPath, outputPath, {
        videoCodec: "copy",
        audioCodec: "copy",
        extraOptions: ["-movflags", "faststart"],
      });
      console.log("[transcode] Remux succeeded");
    } catch (remuxErr) {
      // Step 2: Remux failed — do a lightweight re-encode with low memory usage
      console.log("[transcode] Remux failed, falling back to lightweight re-encode...");
      // Clean partial output
      try { if (existsSync(outputPath)) unlinkSync(outputPath); } catch {}

      await runFfmpeg(inputPath, outputPath, {
        videoCodec: "libx264",
        audioCodec: "aac",
        extraOptions: [
          "-movflags", "faststart",
          "-pix_fmt", "yuv420p",
          "-crf", "28",              // slightly lower quality = less memory
          "-preset", "ultrafast",    // fastest, least memory
          "-tune", "fastdecode",
          "-vf", "scale='min(1080,iw)':-2",  // cap at 1080p width
          "-r", "30",
          "-ar", "44100",
          "-ac", "2",
          "-threads", "1",           // single thread = less memory
          "-max_muxing_queue_size", "64",
        ],
      });
      console.log("[transcode] Re-encode succeeded");
    }

    const buffer = await readFileToBuffer(outputPath);
    console.log("[transcode] Output size:", (buffer.length / 1024 / 1024).toFixed(1), "MB");

    return { buffer, mimeType: "video/mp4" };
  } finally {
    // Clean up temp files
    try { if (existsSync(inputPath)) unlinkSync(inputPath); } catch {}
    try { if (existsSync(outputPath)) unlinkSync(outputPath); } catch {}
  }
}

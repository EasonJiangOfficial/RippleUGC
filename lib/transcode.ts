/**
 * Video transcoding for Instagram/TikTok compatibility.
 * Converts any video to H.264 MP4 with moov atom at front (faststart).
 * Uses ffmpeg binary via @ffmpeg-installer/ffmpeg + fluent-ffmpeg.
 */
import ffmpeg from "fluent-ffmpeg";
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";
import { createWriteStream, createReadStream, unlinkSync, existsSync, mkdirSync } from "fs";
import { Readable } from "stream";
import { join } from "path";
import { randomBytes } from "crypto";

ffmpeg.setFfmpegPath(ffmpegInstaller.path);

const TMP_DIR = "/tmp/rippleugc-transcode";

// Ensure tmp dir exists
if (!existsSync(TMP_DIR)) {
  mkdirSync(TMP_DIR, { recursive: true });
}

/**
 * Download a video from a URL, transcode to Instagram-compatible MP4,
 * and return the transcoded file as a Buffer.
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
    const response = await fetch(videoUrl);
    if (!response.ok) throw new Error(`Failed to download video: ${response.status}`);

    const fileStream = createWriteStream(inputPath);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("No response body");

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      fileStream.write(Buffer.from(value));
    }
    fileStream.end();
    await new Promise<void>((resolve) => fileStream.on("finish", () => resolve()));
    console.log("[transcode] Downloaded to", inputPath);

    // Transcode with ffmpeg
    console.log("[transcode] Transcoding...");
    await new Promise<void>((resolve, reject) => {
      ffmpeg(inputPath)
        .videoCodec("libx264")
        .audioCodec("aac")
        .format("mp4")
        .outputOptions([
          "-movflags", "faststart",  // moov atom at front — required by Instagram
          "-pix_fmt", "yuv420p",     // 4:2:0 chroma — required by Instagram
          "-crf", "23",              // good quality / reasonable file size
          "-preset", "fast",         // balance speed vs compression
          "-r", "30",               // 30 FPS
          "-ar", "48000",           // 48kHz audio — Instagram standard
          "-ac", "2",               // stereo
        ])
        .on("start", (cmd) => console.log("[transcode] ffmpeg:", cmd))
        .on("end", () => {
          console.log("[transcode] Transcode complete");
          resolve();
        })
        .on("error", (err) => {
          console.error("[transcode] ffmpeg error:", err.message);
          reject(err);
        })
        .save(outputPath);
    });

    // Read output file to buffer
    const chunks: Buffer[] = [];
    const readStream = createReadStream(outputPath);
    for await (const chunk of readStream) {
      chunks.push(Buffer.from(chunk));
    }
    const buffer = Buffer.concat(chunks);
    console.log("[transcode] Output size:", (buffer.length / 1024 / 1024).toFixed(1), "MB");

    return { buffer, mimeType: "video/mp4" };
  } finally {
    // Clean up temp files
    try { if (existsSync(inputPath)) unlinkSync(inputPath); } catch {}
    try { if (existsSync(outputPath)) unlinkSync(outputPath); } catch {}
  }
}

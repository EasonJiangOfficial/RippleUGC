/**
 * WORKER ONLY: turn a media file too big for a direct Groq upload into one or
 * more small audio files, transcribe them in order, and join the result.
 *
 * Never import this statically from anything the Next.js app loads: it spawns
 * ffmpeg, which a Vercel function does not have. lib/transcription.ts reaches
 * it through a bundler-ignored dynamic import on the worker path only.
 *
 * ## Measured 2026-10-13 (Groq whisper-large-v3-turbo, production key)
 *
 *   | media                  | as video     | mono 16 kHz opus 32 kbps (ogg) | Groq          |
 *   | 7.9 min, 720p          | 92.0 MB (reset) | 1.9 MB                      | 200 in 1.7 s  |
 *   | 15.5 min, 720p         | 147.8 MB     | 3.8 MB                         | 200 in 2.7 s  |
 *
 * Both returned every scripted word. mp3 at the same settings was also
 * accepted; opus is kept because it is the better codec at 32 kbps. At 32 kbps
 * the audio passes the 24 MB direct-upload limit only after ~100 minutes, so
 * splitting is the rare path; it splits on 20-minute boundaries.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { getFfmpegBin } from "@/lib/posting/transcode-for-instagram";
import {
  ASR_DIRECT_UPLOAD_MAX_BYTES,
  EmptyTranscriptError,
  joinChunkTranscripts,
  type GroqTranscriptionResult,
} from "@/lib/groq-transcription";

const execFileAsync = promisify(execFile);

/** One ffmpeg run may take this long (a demux of an hour of video is ~seconds). */
const FFMPEG_TIMEOUT_MS = 10 * 60 * 1000;

/** Split audio still over the upload limit into chunks of this many seconds. */
export const ASR_CHUNK_SEC = 20 * 60;

/** The audio settings sent to Groq: no video, mono, 16 kHz, opus 32 kbps. */
export const ASR_AUDIO_ARGS = [
  "-vn", "-sn", "-dn",
  "-map", "0:a:0",
  "-ac", "1",
  "-ar", "16000",
  "-c:a", "libopus",
  "-b:a", "32k",
  "-f", "ogg",
] as const;

/** Extract the first audio track of `input` into `output` (ogg/opus). */
export async function extractAudio(input: string, output: string): Promise<void> {
  try {
    await execFileAsync(
      await getFfmpegBin(),
      ["-nostdin", "-y", "-v", "error", "-i", input, ...ASR_AUDIO_ARGS, output],
      { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
    );
  } catch (err) {
    const stderr = String((err as { stderr?: unknown }).stderr ?? "");
    // `-map 0:a:0` on a silent video. Worded so transcribeFailureCopy shows
    // the "no sound" copy instead of a generic failure.
    if (/matches no streams/i.test(stderr)) {
      throw new Error("The video has no audio track to transcribe");
    }
    throw new Error(`Audio extraction failed: ${stderr.trim().slice(0, 300) || (err as Error).message}`);
  }
}

/** Split `input` into `chunkSec`-long ogg files in `dir`; returns them in order. */
export async function splitAudio(
  input: string,
  dir: string,
  chunkSec: number = ASR_CHUNK_SEC,
): Promise<string[]> {
  await execFileAsync(
    await getFfmpegBin(),
    [
      "-nostdin", "-y", "-v", "error", "-i", input,
      "-f", "segment", "-segment_time", String(chunkSec), "-c", "copy",
      join(dir, "asr-chunk-%03d.ogg"),
    ],
    { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
  );
  return (await readdir(dir))
    .filter((f) => /^asr-chunk-\d{3}\.ogg$/.test(f))
    .sort()
    .map((f) => join(dir, f));
}

/** Uploads one audio file to Groq (the caller binds attribution). */
export type TranscribeAudio = (
  audio: ArrayBuffer,
  filename: string,
) => Promise<GroqTranscriptionResult>;

export interface LargeMediaDeps {
  extractAudio: (input: string, output: string) => Promise<void>;
  splitAudio: (input: string, dir: string) => Promise<string[]>;
  sizeOf: (path: string) => Promise<number>;
  read: (path: string) => Promise<ArrayBuffer>;
}

async function readArrayBuffer(path: string): Promise<ArrayBuffer> {
  const buf = await readFile(path);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

const defaultDeps: LargeMediaDeps = {
  extractAudio,
  splitAudio: (input, dir) => splitAudio(input, dir),
  sizeOf: async (path) => (await stat(path)).size,
  read: readArrayBuffer,
};

/**
 * Transcribe a media file too big to upload as-is: extract its audio into
 * `workDir`, split that only if it is still over the direct-upload limit,
 * transcribe the pieces in order and join them. Returns ONE result whose
 * duration is the sum of the pieces, so the caller reconciles the budget once.
 *
 * A piece with no speech is skipped; if every piece is empty this throws
 * {@link EmptyTranscriptError} carrying the summed duration (the minutes were
 * still processed). Any other failure throws, and the caller releases its
 * budget reservation as for a direct upload.
 */
export async function transcribeLargeMediaFile(
  mediaPath: string,
  workDir: string,
  transcribe: TranscribeAudio,
  deps: LargeMediaDeps = defaultDeps,
): Promise<GroqTranscriptionResult> {
  const audioPath = join(workDir, "asr-audio.ogg");
  await deps.extractAudio(mediaPath, audioPath);

  const audioBytes = await deps.sizeOf(audioPath);
  const pieces =
    audioBytes > ASR_DIRECT_UPLOAD_MAX_BYTES
      ? await deps.splitAudio(audioPath, workDir)
      : [audioPath];
  if (pieces.length === 0) throw new Error("Audio split produced no chunks");

  const results: GroqTranscriptionResult[] = [];
  for (const [i, piece] of pieces.entries()) {
    try {
      results.push(await transcribe(await deps.read(piece), `audio-${i}.ogg`));
    } catch (err) {
      if (!(err instanceof EmptyTranscriptError)) throw err;
      results.push({ text: "", durationSec: err.durationSec });
    }
  }

  const joined = joinChunkTranscripts(results);
  console.log(
    `[asr] long media: audio=${audioBytes} bytes pieces=${pieces.length} ` +
      `mediaSec=${joined.durationSec ?? "?"}`,
  );
  if (!joined.text) throw new EmptyTranscriptError(joined.durationSec);
  return joined;
}

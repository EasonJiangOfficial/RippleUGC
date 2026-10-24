/**
 * `promisify(execFile)` with its failures redacted.
 *
 * A failed execFile rejects with `Command failed: <bin> <every arg>` plus the
 * child's stderr/stdout. When an arg is a presigned S3 URL (ffprobe/ffmpeg
 * range-reading a source), that message carries the AWS access key id and a
 * live signature — and it is exactly the text that gets logged, stored as the
 * BullMQ `failedReason`, and written to DB error columns. Redacting the error
 * HERE, where it is created, covers every one of those sinks at once.
 *
 * Use this instead of `promisify(execFile)` anywhere under lib/ or worker/
 * (guarded by `__tests__/log-redact-guard.test.ts`). Worker/server only — it
 * imports node:child_process.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { redactError } from "@/lib/log-redact";

const rawExecFileAsync = promisify(execFile);

export const execFileAsync = (async (...args: Parameters<typeof rawExecFileAsync>) => {
  try {
    return await rawExecFileAsync(...args);
  } catch (err) {
    throw redactError(err);
  }
}) as typeof rawExecFileAsync;

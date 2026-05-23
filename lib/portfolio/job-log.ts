/**
 * Batched logger for portfolio generation jobs.
 *
 * The worker streams Claude CLI stdout/stderr and emits phase markers; rather
 * than INSERT-per-line (which can hit the DB hundreds of times in a few
 * seconds for a chatty build), lines are buffered and flushed in batches.
 *
 * Public surface:
 *   - createJobLogger(jobId) → handle with `info`, `warn`, `error`, `phase`,
 *     `stdout`, `stderr`, `flush`, `close`.
 *
 * The logger is "best effort": a DB write failure is logged to the console
 * but never bubbles back into the build pipeline. We never want a logging
 * outage to take down a portfolio generation.
 */
import { prisma } from "@/lib/prisma";

/** Possible levels for a PortfolioJobLog row. */
export type JobLogLevel =
  | "INFO"
  | "WARN"
  | "ERROR"
  | "STDOUT"
  | "STDERR"
  | "PHASE";

/** Max message bytes persisted per row — defense against a runaway line. */
const MAX_MESSAGE_BYTES = 8 * 1024;
/** Flush as soon as the buffer reaches this many rows. */
const BATCH_SIZE = 25;
/** Flush at least this often even if the buffer never fills. */
const FLUSH_INTERVAL_MS = 1000;

interface BufferedLog {
  portfolioJobId: string;
  timestamp: Date;
  level: JobLogLevel;
  message: string;
}

export interface JobLogger {
  /** Persist an INFO-level message. */
  info: (message: string) => void;
  /** Persist a WARN-level message. */
  warn: (message: string) => void;
  /** Persist an ERROR-level message. */
  error: (message: string) => void;
  /** Persist a phase-marker (e.g. "preparing workdir", "build complete"). */
  phase: (message: string) => void;
  /** Persist a raw stdout line from a child process. */
  stdout: (line: string) => void;
  /** Persist a raw stderr line from a child process. */
  stderr: (line: string) => void;
  /** Force-flush whatever is currently buffered. */
  flush: () => Promise<void>;
  /** Stop the auto-flush interval and flush one last time. */
  close: () => Promise<void>;
}

/**
 * Truncate a message to MAX_MESSAGE_BYTES on a UTF-8 boundary. A single line
 * of `npm install` output can occasionally explode (looking at you, `npx`
 * progress bars rewriting in-place); this guards both DB row size and the
 * round-trip cost of the polling endpoint.
 */
function truncate(message: string): string {
  // Cheap path — most lines are well under the cap.
  if (message.length <= MAX_MESSAGE_BYTES) return message;
  return message.slice(0, MAX_MESSAGE_BYTES) + "…[truncated]";
}

/**
 * Create a batched logger bound to a single PortfolioJob.id.
 *
 * Returns immediately; flushes happen on a 1s interval and also when the
 * buffer reaches BATCH_SIZE. Call `close()` from a `finally` block to ensure
 * the last batch is persisted.
 */
export function createJobLogger(portfolioJobId: string): JobLogger {
  const buffer: BufferedLog[] = [];
  let flushPromise: Promise<void> = Promise.resolve();
  let closed = false;

  const flushNow = async (): Promise<void> => {
    if (buffer.length === 0) return;
    // Swap-then-write so a concurrent enqueue doesn't lose rows.
    const batch = buffer.splice(0, buffer.length);
    try {
      await prisma.portfolioJobLog.createMany({
        data: batch.map((b) => ({
          portfolioJobId: b.portfolioJobId,
          timestamp: b.timestamp,
          level: b.level,
          message: b.message,
        })),
      });
    } catch (err) {
      // Best-effort: never let logging propagate up.
      // eslint-disable-next-line no-console
      console.warn(
        `[portfolio-worker] job-log flush failed (${batch.length} rows):`,
        err,
      );
    }
  };

  const scheduleFlush = (): void => {
    // Chain so flushes are sequential — avoids interleaved DB connections.
    flushPromise = flushPromise.then(flushNow);
  };

  const enqueue = (level: JobLogLevel, message: string): void => {
    if (closed) return;
    const trimmed = message.trim();
    if (trimmed.length === 0) return;
    buffer.push({
      portfolioJobId,
      timestamp: new Date(),
      level,
      message: truncate(trimmed),
    });
    if (buffer.length >= BATCH_SIZE) scheduleFlush();
  };

  // Periodic flush keeps the UI close-to-real-time even on quiet phases.
  const interval = setInterval(scheduleFlush, FLUSH_INTERVAL_MS);
  // `unref` is missing in some bundlers' DOM-typed Timer; guard the call.
  if (typeof (interval as { unref?: () => void }).unref === "function") {
    (interval as { unref: () => void }).unref();
  }

  return {
    info: (message: string) => enqueue("INFO", message),
    warn: (message: string) => enqueue("WARN", message),
    error: (message: string) => enqueue("ERROR", message),
    phase: (message: string) => enqueue("PHASE", message),
    stdout: (line: string) => enqueue("STDOUT", line),
    stderr: (line: string) => enqueue("STDERR", line),
    flush: async () => {
      scheduleFlush();
      await flushPromise;
    },
    close: async () => {
      closed = true;
      clearInterval(interval);
      scheduleFlush();
      await flushPromise;
    },
  };
}

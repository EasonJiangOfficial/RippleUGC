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

/** Max message bytes (UTF-8) persisted per row — guards against a runaway line. */
const MAX_MESSAGE_BYTES = 8 * 1024;
/** Flush as soon as the buffer reaches this many rows. */
const BATCH_SIZE = 25;
/** Flush at least this often even if the buffer never fills. */
const FLUSH_INTERVAL_MS = 1000;
/** How many times to retry a failed createMany before dropping a batch. */
const FLUSH_RETRIES = 2;
/**
 * Hard ceiling on rows queued in memory. Beyond this we drop oldest with a
 * single synthetic "log-loss" row so a runaway-chatty build can't OOM the
 * worker before flushes catch up.
 */
const MAX_BUFFER_ROWS = 5_000;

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
 * Truncate a message to MAX_MESSAGE_BYTES bytes (UTF-8). A single line of
 * `npm install` output can occasionally explode (looking at you, `npx`
 * progress bars rewriting in-place); this guards both DB row size and the
 * round-trip cost of the polling endpoint. We measure with Buffer.byteLength
 * so multibyte characters can't sneak past the cap.
 */
function truncate(message: string): string {
  // Cheap fast-path — most lines are well under the cap.
  if (
    message.length <= MAX_MESSAGE_BYTES &&
    Buffer.byteLength(message, "utf8") <= MAX_MESSAGE_BYTES
  ) {
    return message;
  }
  // Slice to a safe character count, then keep chipping if the resulting
  // bytes still exceed the cap (the worst case is 4-byte emoji-heavy text).
  let sliced = message.slice(0, MAX_MESSAGE_BYTES);
  while (Buffer.byteLength(sliced, "utf8") > MAX_MESSAGE_BYTES) {
    sliced = sliced.slice(0, Math.floor(sliced.length * 0.9));
  }
  return sliced + "…[truncated]";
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
  // The chain of pending flushes. Defensive `.catch` so a single rejected
  // flush can't poison the chain — flushNow already swallows DB errors but
  // we belt-and-suspenders here against future refactors.
  let flushPromise: Promise<void> = Promise.resolve();
  // Coalescing flag: prevents the unbounded `.then(flushNow)` pile-up under
  // a chatty stdout burst (every row past BATCH_SIZE was previously chaining
  // a new flush). With this flag, at most one extra flush is queued behind
  // the running one.
  let flushScheduled = false;
  let closed = false;
  // Count of rows we permanently dropped to enforce the in-memory ceiling —
  // surfaced once per flush as a single synthetic WARN.
  let overflowDropped = 0;

  const flushNow = async (): Promise<void> => {
    if (buffer.length === 0) return;
    // Swap-then-write so a concurrent enqueue doesn't lose rows.
    const batch = buffer.splice(0, buffer.length);
    // Capture and clear the overflow counter atomically — if we dropped
    // rows under load, append a single WARN to the batch so the UI sees
    // exactly why a chunk went missing.
    const dropped = overflowDropped;
    overflowDropped = 0;
    if (dropped > 0) {
      batch.push({
        portfolioJobId,
        timestamp: new Date(),
        level: "WARN",
        message: `[log-overflow] dropped ${dropped} buffered rows over the ${MAX_BUFFER_ROWS}-row in-memory cap`,
      });
    }
    const data = batch.map((b) => ({
      portfolioJobId: b.portfolioJobId,
      timestamp: b.timestamp,
      level: b.level,
      message: b.message,
    }));
    // One retry pass to absorb transient connection blips (idle pool eviction,
    // brief Postgres restarts). After FLUSH_RETRIES we surface a single
    // synthetic ERROR row so the UI shows "logs dropped" instead of going
    // mysteriously quiet — but we never throw back into the worker.
    let lastErr: unknown = null;
    for (let attempt = 0; attempt <= FLUSH_RETRIES; attempt++) {
      try {
        await prisma.portfolioJobLog.createMany({ data });
        return;
      } catch (err) {
        lastErr = err;
        if (attempt < FLUSH_RETRIES) {
          await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
        }
      }
    }
    // eslint-disable-next-line no-console
    console.warn(
      `[portfolio-worker] job-log flush dropped ${batch.length} rows:`,
      lastErr,
    );
    // Best-effort sentinel — single row, single retry. If THIS also fails
    // we accept silent loss rather than blocking generation.
    try {
      await prisma.portfolioJobLog.create({
        data: {
          portfolioJobId,
          timestamp: new Date(),
          level: "WARN",
          message: `[log-loss] dropped ${batch.length} buffered log lines after ${FLUSH_RETRIES + 1} attempts`,
        },
      });
    } catch {
      /* swallow — logging must never propagate */
    }
  };

  const scheduleFlush = (): void => {
    if (flushScheduled) return; // one queued flush is enough.
    flushScheduled = true;
    // Chain so flushes are sequential — avoids interleaved DB connections.
    // Catch defensively so a thrown flushNow can never poison subsequent
    // flushes; flushNow is supposed to swallow its own errors but a refactor
    // could leak one and silently break logging for the rest of the job.
    flushPromise = flushPromise
      .catch(() => undefined)
      .then(async () => {
        flushScheduled = false;
        await flushNow();
      });
  };

  const enqueue = (level: JobLogLevel, message: string): void => {
    if (closed) return;
    const trimmed = message.trim();
    if (trimmed.length === 0) return;
    // Hard buffer cap — drop oldest with an overflow counter rather than
    // letting a runaway build OOM the worker before a flush catches up.
    if (buffer.length >= MAX_BUFFER_ROWS) {
      buffer.shift();
      overflowDropped++;
    }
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

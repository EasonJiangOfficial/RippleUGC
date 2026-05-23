/**
 * Structured failure context for the portfolio generation worker.
 *
 * Every `throw` in the generation pipeline is wrapped as a `GenerationError`
 * carrying a `phase` + a typed `context` payload. The worker captures both
 * into PortfolioJob.errorPhase / errorContext when marking the job FAILED,
 * so the admin Portfolio Detail panel can show "why" without re-running.
 *
 * Pure helpers — no Prisma, no fs, no child_process. Importable by tests
 * without booting the worker stack.
 */
import { existsSync } from "fs";
import path from "path";

/**
 * Phases mapped to a categorized user-friendly summary in the UI.
 *
 * Most phases are real generation failures. Two operational phases are NOT
 * end-user failures but still recorded on PortfolioJob.errorPhase for audit:
 *   - "SKIPPED"   — the worker no-op'd a stale enqueue (deleted portfolio,
 *                   already-succeeded job). Logged for audit; the portfolio
 *                   row is left untouched and the creator is NOT emailed.
 *   - "RATE_LIMIT" — daily-generation-cap deferral. The job will retry on
 *                    BullMQ's backoff; the portfolio row is left untouched
 *                    and the creator is NOT emailed.
 */
export type GenerationErrorPhase =
  | "BRIEF_BUILD"
  | "ASSET_SIGNING"
  | "CLI_SPAWN"
  | "CLI_TIMEOUT"
  | "CLI_NONZERO"
  | "OUT_MISSING"
  | "BUILD"
  | "DEPLOY"
  | "RATE_LIMIT"
  | "SKIPPED"
  | "UNKNOWN";

/**
 * Generic context bag. The two `tail` fields are intentionally large enough
 * to capture meaningful debugging info (~10 KB each) but capped to keep the
 * JSON row from ballooning.
 */
export interface GenerationErrorContext {
  /** Process exit code, when applicable. */
  exitCode?: number | null;
  /** Wall-clock duration of the phase that failed. */
  durationMs?: number;
  /** Trailing stdout (post-redaction). */
  stdoutTail?: string;
  /** Trailing stderr (post-redaction). */
  stderrTail?: string;
  /**
   * Workdir snapshot — names of immediate children of the temp workdir at
   * the moment of failure. Critical for OUT_MISSING: lets the admin see if
   * the skill wrote to `./dist`, `./build`, `./site/` instead of `./out`.
   */
  workdirEntries?: string[];
  /** Whether key expected directories existed at failure time. */
  workdirChecks?: Record<string, boolean>;
  /** Hash of the brief used (so a regen with the same input is identifiable). */
  briefHash?: string;
  /** Free-form notes (e.g. which dependency-install step failed). */
  notes?: string;
}

/** Trailing-bytes cap on stdout/stderr captured into the error context. */
const TAIL_BYTES = 10 * 1024;
/** Max workdir-entry names captured into errorContext.workdirEntries. */
const MAX_WORKDIR_ENTRIES = 200;
/** Per-entry name length cap. */
const MAX_WORKDIR_ENTRY_LEN = 256;
/** Free-form notes cap (UTF-8 bytes). */
const MAX_NOTES_BYTES = 4 * 1024;

export class GenerationError extends Error {
  readonly phase: GenerationErrorPhase;
  readonly context: GenerationErrorContext;

  constructor(
    phase: GenerationErrorPhase,
    message: string,
    context: GenerationErrorContext = {},
  ) {
    super(message);
    this.name = "GenerationError";
    this.phase = phase;
    // Always store a sanitized copy — guards against an oversized JSON payload
    // breaking the Prisma update on the failure path (where we most need it
    // to land). See sanitizeGenerationErrorContext for the rules.
    this.context = sanitizeGenerationErrorContext(context);
  }
}

/**
 * Slice an output stream to the last TAIL_BYTES UTF-8 bytes.
 *
 * Previous version sliced by JavaScript string length (UTF-16 code units),
 * which allowed multibyte-heavy output to exceed the intended 10 KB cap.
 * Byte-aware slicing is precise and also ensures we don't split a multibyte
 * sequence — we round forward to the next valid UTF-8 start byte after the
 * cut so the persisted tail is always valid UTF-8.
 */
export function tail(text: string | null | undefined): string {
  return tailBytes(text, TAIL_BYTES);
}

/**
 * Internal byte-cap helper — keeps the LAST `maxBytes` UTF-8 bytes of
 * `text`, cutting only on a code-point boundary. Used by `tail()` (10 KB
 * cap) and the notes-field truncator (4 KB cap). Exported via tests.
 */
function tailBytes(text: string | null | undefined, maxBytes: number): string {
  if (!text) return "";
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString("utf8");
}

/**
 * JSON-safe / size-bounded copy of a GenerationErrorContext. The worker
 * writes the result into `PortfolioJob.errorContext` (Prisma `Json`), and an
 * oversized or non-serializable payload would either break the FAILED update
 * or balloon the admin GET. We strip unknown keys, cap arrays / string
 * fields, and let downstream callers safely persist without a defensive
 * try/catch every time.
 */
export function sanitizeGenerationErrorContext(
  ctx: GenerationErrorContext,
): GenerationErrorContext {
  const out: GenerationErrorContext = {};
  if (typeof ctx.exitCode === "number" || ctx.exitCode === null) {
    out.exitCode = ctx.exitCode ?? null;
  }
  if (typeof ctx.durationMs === "number" && Number.isFinite(ctx.durationMs)) {
    out.durationMs = Math.max(0, Math.floor(ctx.durationMs));
  }
  if (typeof ctx.stdoutTail === "string") {
    out.stdoutTail = tail(ctx.stdoutTail);
  }
  if (typeof ctx.stderrTail === "string") {
    out.stderrTail = tail(ctx.stderrTail);
  }
  if (Array.isArray(ctx.workdirEntries)) {
    const filtered = ctx.workdirEntries
      .filter((e): e is string => typeof e === "string")
      .map((e) => (e.length > MAX_WORKDIR_ENTRY_LEN
        ? e.slice(0, MAX_WORKDIR_ENTRY_LEN) + "…"
        : e));
    out.workdirEntries = filtered.slice(0, MAX_WORKDIR_ENTRIES);
    if (filtered.length > MAX_WORKDIR_ENTRIES) {
      out.notes = (out.notes ? out.notes + " · " : "") +
        `workdir-entries truncated (${filtered.length} → ${MAX_WORKDIR_ENTRIES})`;
    }
  }
  if (ctx.workdirChecks && typeof ctx.workdirChecks === "object") {
    const checks: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(ctx.workdirChecks)) {
      if (typeof k === "string" && typeof v === "boolean") checks[k] = v;
    }
    out.workdirChecks = checks;
  }
  if (typeof ctx.briefHash === "string") {
    out.briefHash = ctx.briefHash.slice(0, 64);
  }
  if (typeof ctx.notes === "string") {
    // Combine any incoming notes with whatever sanitize already wrote, then
    // byte-cap. Use the byte-aware tail helper so a multibyte-heavy note
    // can't slip past the 4 KB cap and so we never cut mid-codepoint.
    const combined = out.notes ? `${out.notes} · ${ctx.notes}` : ctx.notes;
    out.notes = tailBytes(combined, MAX_NOTES_BYTES);
  }
  return out;
}

/**
 * Snapshot the immediate children of a workdir + check the expected output
 * dirs the various build skeletons might use. Used inside catch blocks to
 * capture what existed at failure time without throwing.
 */
export function snapshotWorkdir(
  workdir: string,
  readdir: (p: string) => string[],
): { entries: string[]; checks: Record<string, boolean> } {
  let entries: string[] = [];
  try {
    entries = workdir && existsSync(workdir) ? readdir(workdir).sort() : [];
  } catch {
    entries = [];
  }
  // If the listing exceeds the cap, reserve the last slot for a sentinel
  // entry so the admin reading `errorContext.workdirEntries` SEES that a
  // truncation happened. We cap at MAX-1 real entries + 1 sentinel so the
  // total stays at MAX (avoids the downstream sanitizer's identical cap
  // re-trimming the sentinel away).
  if (entries.length > MAX_WORKDIR_ENTRIES) {
    const originalCount = entries.length;
    entries = entries.slice(0, MAX_WORKDIR_ENTRIES - 1);
    entries.push(
      `…[${originalCount - (MAX_WORKDIR_ENTRIES - 1)} more entries truncated]`,
    );
  }
  // Known directories an LLM-generated build might use as its output root.
  const candidates = ["out", "dist", "build", "site", "public", "_site"];
  const checks: Record<string, boolean> = {};
  for (const c of candidates) {
    try {
      checks[c] = existsSync(path.join(workdir, c));
    } catch {
      checks[c] = false;
    }
  }
  return { entries, checks };
}

/**
 * Detect whether an Error already carries phase/context (i.e. the worker
 * is re-raising a GenerationError from a nested helper). Avoids overwriting
 * the original specific phase with `UNKNOWN`.
 */
export function isGenerationError(e: unknown): e is GenerationError {
  return (
    e instanceof Error &&
    (e as { phase?: unknown }).phase !== undefined &&
    (e as { context?: unknown }).context !== undefined
  );
}

/**
 * Map a phase to the user-facing summary shown on the public status page.
 * Keep these intentionally non-technical — the rich detail lives behind the
 * "show full log" disclosure.
 */
export function friendlyPhaseSummary(
  phase: GenerationErrorPhase | null | undefined,
): { title: string; body: string } {
  switch (phase) {
    case "BRIEF_BUILD":
      return {
        title: "Preparing your brief",
        body: "Something went wrong while preparing your portfolio brief. Our team has been notified.",
      };
    case "ASSET_SIGNING":
      return {
        title: "Asset access failed",
        body: "We couldn't access one of your uploaded assets. Please re-upload and try again.",
      };
    case "CLI_SPAWN":
      return {
        title: "Build worker failed to start",
        body: "Our AI designer couldn't start. We're investigating.",
      };
    case "CLI_TIMEOUT":
      return {
        title: "Generation timed out",
        body: "Your portfolio took longer than expected. Retry from your status page.",
      };
    case "CLI_NONZERO":
      return {
        title: "AI designer hit an error",
        body: "The AI step exited unexpectedly. Our team has been notified.",
      };
    case "OUT_MISSING":
      return {
        title: "Skill output missing",
        body: "The AI designer ran but didn't produce a site directory. Our team has been notified.",
      };
    case "BUILD":
      return {
        title: "Build failed",
        body: "Your generated site didn't compile. Our team has been notified.",
      };
    case "DEPLOY":
      return {
        title: "Deploy failed",
        body: "Your site built successfully but couldn't be published. Our team is investigating.",
      };
    case "RATE_LIMIT":
      // Operational deferral, not a failure — shown on the status page when
      // the daily generation cap was hit. The job is still queued and will
      // re-run automatically.
      return {
        title: "Waiting for capacity",
        body: "We've hit today's generation cap. Your portfolio will start automatically when capacity is available — no action needed.",
      };
    case "SKIPPED":
      // Stale-enqueue no-op — the portfolio row was deleted or the job
      // already succeeded. End-users shouldn't normally see this; it's an
      // audit phase, but the summary keeps the categorization-invariant
      // test (unique titles per phase) honest.
      return {
        title: "Generation skipped",
        body: "This job was skipped because the portfolio is no longer active or has already finished.",
      };
    case "UNKNOWN":
    default:
      return {
        title: "Generation hit a snag",
        body: "Something unexpected happened. Our team has been notified.",
      };
  }
}

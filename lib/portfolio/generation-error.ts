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

/** Phases mapped to a categorized user-friendly summary in the UI. */
export type GenerationErrorPhase =
  | "BRIEF_BUILD"
  | "ASSET_SIGNING"
  | "CLI_SPAWN"
  | "CLI_TIMEOUT"
  | "CLI_NONZERO"
  | "OUT_MISSING"
  | "BUILD"
  | "DEPLOY"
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
    this.context = context;
  }
}

/** Slice an output stream to the last TAIL_BYTES characters. */
export function tail(text: string | null | undefined): string {
  if (!text) return "";
  if (text.length <= TAIL_BYTES) return text;
  return text.slice(-TAIL_BYTES);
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
    case "UNKNOWN":
    default:
      return {
        title: "Generation hit a snag",
        body: "Something unexpected happened. Our team has been notified.",
      };
  }
}

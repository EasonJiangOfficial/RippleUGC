/**
 * Zod schemas + types for the Sapient brain-response API.
 *
 * Host is `www.thesapientcompany.com` (NOT `api.…`, which is docs-only and
 * 404s on POST — a backtest gotcha). Bearer `sk_live_…` auth. We validate the
 * fields we consume and tolerate extras (the API adds fields per request
 * options like include_raw / include_fmri), so a schema lag never hard-fails a
 * real scan.
 */
import { z } from "zod";
import { LENSES } from "./features";

/** Per-lens numeric map (all optional — a scan may omit a lens). */
const lensScores = z
  .object(Object.fromEntries(LENSES.map((l) => [l, z.number().nullish()])))
  .partial()
  .passthrough();

const benchmarkEntry = z
  .object({
    percentile: z.number().nullish(),
    label: z.string().nullish(),
  })
  .passthrough();

export const timelinePointSchema = z
  .object({
    second: z.number().nullish(),
    scores: lensScores.nullish(),
    raw: z.record(z.string(), z.number()).nullish(),
    raw_labeled: z.unknown().nullish(),
    benchmark: z
      .object(Object.fromEntries(LENSES.map((l) => [l, benchmarkEntry.nullish()])))
      .partial()
      .passthrough()
      .nullish(),
    reasons: z.unknown().nullish(),
  })
  .passthrough();

export const momentSchema = z
  .object({
    type: z.string().nullish(),
    lens: z.string().nullish(),
    second: z.number().nullish(),
    from: z.number().nullish(),
    to: z.number().nullish(),
    delta: z.number().nullish(),
    z: z.number().nullish(),
    reason: z.string().nullish(),
    brainReason: z.string().nullish(),
    contentLine: z.string().nullish(),
  })
  .passthrough();

/**
 * Raw API status (lowercase). Terminal set includes "error" — NOT just
 * complete/failed (backtest gotcha). Anything else is treated as in-flight.
 */
export const RAW_TERMINAL_STATUSES = ["complete", "failed", "error"] as const;

export const sapientScanSchema = z
  .object({
    scan_id: z.string(),
    status: z.string(),
    overall_score: z.number().nullish(),
    grade: z.string().nullish(),
    duration_sec: z.number().nullish(),
    lenses: z.array(z.string()).nullish(),
    timeline: z.array(timelinePointSchema).nullish(),
    moments: z.array(momentSchema).nullish(),
    summary: z.string().nullish(),
    fmri_url: z.string().nullish(),
    // Rich panels — kept as opaque JSON (the UI reads them; we don't re-derive).
    manipulation: z.unknown().nullish(),
    buy_moments: z.array(z.unknown()).nullish(),
  })
  .passthrough();

export type SapientScan = z.infer<typeof sapientScanSchema>;
export type SapientTimelinePoint = z.infer<typeof timelinePointSchema>;
export type SapientMoment = z.infer<typeof momentSchema>;

/** Our normalized lifecycle status, stored on the SapientScan row. */
export type ScanStatus = "QUEUED" | "RUNNING" | "COMPLETE" | "FAILED";

/** Normalize the API's lowercase status into our lifecycle enum. */
export function normalizeStatus(raw: string): ScanStatus {
  const s = raw.toLowerCase();
  if (s === "complete") return "COMPLETE";
  if (s === "failed" || s === "error") return "FAILED";
  if (s === "running" || s === "processing") return "RUNNING";
  return "QUEUED";
}

/** Whether the API status is terminal (no more polling needed). */
export function isTerminalStatus(raw: string): boolean {
  return (RAW_TERMINAL_STATUSES as readonly string[]).includes(
    raw.toLowerCase(),
  );
}

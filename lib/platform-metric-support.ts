/**
 * Which platforms REPORT a share or save count at all.
 *
 * YouTube reports neither shares nor saves and TikTok reports no saves, so the
 * 0 their synced rows store means "not reported", never "nobody shared it".
 * This is a platform rule, not a per-row signal, and it is the ONE copy of it:
 * the Videos card tile (components/org/CreatorVideosCard.tsx), the coach
 * slideout payload (lib/org/post-detail.ts) and the same-video totals
 * (lib/org/video-group.ts) all read it here.
 *
 * Pure and safe in the browser: no Prisma, no I/O.
 */
export type ReportableMetric = "shares" | "saves";

export function metricReported(platform: string, metric: ReportableMetric): boolean {
  if (platform === "YOUTUBE") return false;
  if (metric === "saves" && platform === "TIKTOK") return false;
  return true;
}

/** `n` when the platform reports this metric, else null ("Not reported"). */
export function reportedOrNull(platform: string, metric: ReportableMetric, n: number): number | null {
  return metricReported(platform, metric) ? n : null;
}

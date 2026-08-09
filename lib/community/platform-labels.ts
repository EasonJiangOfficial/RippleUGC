/**
 * The ONE human-facing platform label map for the community surfaces — a PURE
 * module with NO "use client" boundary.
 *
 * WHY IT LIVES HERE AND NOT IN chart-kit. This map was born in
 * `app/community/dashboard/charts/chart-kit.tsx`, which every community chart
 * already imports it from. But chart-kit is a "use client" module that pulls in
 * recharts + framer-motion, and the creator-facing member view deliberately
 * LAZY-loads that bundle (`dynamic(() => import("./charts/MemberDashboardCharts"),
 * { ssr: false })`) so recharts stays out of the initial paint. A non-chart
 * surface that needed a platform label therefore could not import chart-kit
 * without dragging the whole chart bundle back into the first render and
 * undoing that split.
 *
 * So the map MOVED here and chart-kit RE-EXPORTS it: one map, no copy, and any
 * surface can name a platform without paying for recharts. This is exactly the
 * arrangement `components/leaderboard/format.ts` already uses for `fmtCompact`
 * (pure module + re-export from the client module), for the same reason.
 *
 * DO NOT ADD ANOTHER MAP. The repo already carries several
 * `*_PLATFORM_LABELS` objects, and they are NOT interchangeable — they key off
 * different casings and one of them deliberately disagrees on Facebook:
 *
 *   lib/oauth-connect-helpers.ts  lowercase keys  ("instagram")   OAuth connect
 *   lib/oauth-webview.ts          lowercase keys  (+ google-drive) webview shell
 *   lib/posts/needs-reauth.ts     UPPER keys                       reconnect copy
 *   lib/oauth-pfm-return.ts       UPPER keys (no FACEBOOK)         PFM return
 *   lib/campaign/required-platforms.ts  UPPER — FACEBOOK reads
 *                                 "Facebook Reels", per the owner's own wording
 *                                 for campaign requirements
 *
 * THIS map is the community/dashboard one: UPPER-case `DashboardPlatform` keys,
 * plain "Facebook". If a community surface ever needs the "Facebook Reels"
 * wording, that is a campaign-requirement label and belongs to that map.
 */
import type { DashboardPlatform } from "@/lib/community/dashboard-types";

/** Human labels for the platform discriminator. */
export const PLATFORM_LABELS: Record<DashboardPlatform, string> = {
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  YOUTUBE: "YouTube",
  FACEBOOK: "Facebook",
} as const;

/**
 * Label a platform value that is typed as a bare `string` rather than a
 * `DashboardPlatform` — which is how the member-view payload carries it
 * (`MemberLeaderboardRow.platforms: string[]`, `MemberVideo.platform: string`).
 *
 * Case-insensitive so a lowercase producer still lands a real label, and it
 * falls back to the raw value rather than an empty string: an unmapped NEW
 * platform should read oddly, not vanish. Callers rendering user-visible text
 * must go through this instead of printing the value directly — a raw Prisma
 * enum ("INSTAGRAM · TIKTOK · YOUTUBE") is a database value on a customer's
 * screen, which is the defect this helper exists to stop.
 */
export function platformLabel(raw: string): string {
  const key = String(raw ?? "").toUpperCase() as DashboardPlatform;
  return PLATFORM_LABELS[key] ?? raw;
}

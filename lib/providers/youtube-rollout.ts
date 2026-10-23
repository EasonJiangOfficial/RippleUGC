/**
 * The ONE switch that moves YouTube uploads off Post for Me's SHARED Google
 * project onto Ripple's OWN Google project, channel by channel.
 *
 * WHY (measured on production, 2026-10-16): 70 posts in 14 days hit
 * `429 ... 'Video Uploads per day'` on Post for Me's Google project, which every
 * Post for Me customer shares (100 uploads/day for all of them). None hit
 * Ripple's own project, which has its own 100/day and on which Ripple averages
 * about 7 uploads/day. A quota failure already defers to 00:05 Pacific
 * (lib/posts/youtube-quota-defer.ts), so nothing is lost, only late.
 *
 * `YOUTUBE_DIRECT_ROLLOUT`:
 *   off   (default; ANY unknown value means off) — exactly today's behaviour.
 *         Reviewers connect YOUTUBE_DIRECT, everyone else Post for Me.
 *   quota — every YouTube connect or reconnect goes YOUTUBE_DIRECT, and a
 *           creator whose Post for Me YouTube account hit the shared limit in
 *           the last {@link YOUTUBE_SHARED_QUOTA_PROMPT_DAYS} days is asked to
 *           reconnect it.
 *   all   — every YouTube connect goes direct, and EVERY Post for Me YouTube
 *           account is asked to reconnect.
 * Reviewers go direct in every mode.
 *
 * ⚠️ Read by BOTH deploy targets: Vercel (connect routes, the prompt, the PFM
 * reconcile + webhook) and the Railway publish worker (the direct-provider
 * publish guard). Set it on both, or the worker refuses the migrated accounts.
 *
 * Pure: no Prisma, no network. Safe to import from app/layout.tsx.
 */
import { isReviewer } from "@/lib/feature-flags";

export type YouTubeDirectRolloutMode = "off" | "quota" | "all";

/** Window for "had a shared-quota failure" in `quota` mode. */
export const YOUTUBE_SHARED_QUOTA_PROMPT_DAYS = 30;

export function youtubeDirectRolloutMode(
  raw: string | undefined = process.env.YOUTUBE_DIRECT_ROLLOUT,
): YouTubeDirectRolloutMode {
  const v = raw?.trim().toLowerCase();
  return v === "quota" || v === "all" ? v : "off";
}

/** Does a NEW YouTube connect (or a reconnect) by this user go YOUTUBE_DIRECT? */
export function youtubeConnectGoesDirect(
  adminRole: string | null | undefined,
  mode: YouTubeDirectRolloutMode = youtubeDirectRolloutMode(),
): boolean {
  return isReviewer(adminRole) || mode !== "off";
}

/**
 * May a YOUTUBE_DIRECT row publish for this user? Reviewers always; anyone else
 * only while the rollout is on. `off` keeps the publish paths' reviewer-only
 * refusal byte-for-byte, so switching off is a real kill switch.
 */
export function youtubeDirectPublishAllowed(
  adminRole: string | null | undefined,
  mode: YouTubeDirectRolloutMode = youtubeDirectRolloutMode(),
): boolean {
  return youtubeConnectGoesDirect(adminRole, mode);
}

/**
 * May a Post for Me write (reconcile, webhook) overwrite this existing row?
 * No while the rollout is on and the row is already YOUTUBE_DIRECT: the channel
 * is still connected at Post for Me, so every passive reconcile (every
 * /accounts and UGC deal page mount) would otherwise flip a migrated row back
 * to Post for Me with a placeholder token. With the rollout `off` Post for Me
 * wins again, which is what makes `off` a rollback.
 */
export function pfmMayOverwriteRow(
  existing: { platform: string; provider: string } | null | undefined,
  mode: YouTubeDirectRolloutMode = youtubeDirectRolloutMode(),
): boolean {
  if (!existing || mode === "off") return true;
  return !(
    String(existing.platform).toUpperCase() === "YOUTUBE" &&
    existing.provider === "YOUTUBE_DIRECT"
  );
}

/** Should this account show the "reconnect YouTube" prompt? */
export function shouldPromptYouTubeDirectReconnect(
  account: { platform: string; provider: string },
  hadSharedQuotaFailure: boolean,
  mode: YouTubeDirectRolloutMode = youtubeDirectRolloutMode(),
): boolean {
  if (String(account.platform).toUpperCase() !== "YOUTUBE") return false;
  if (account.provider !== "POST_FOR_ME") return false;
  if (mode === "all") return true;
  if (mode === "quota") return hadSharedQuotaFailure;
  return false;
}

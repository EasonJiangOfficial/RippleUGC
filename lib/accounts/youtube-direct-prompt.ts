/**
 * Which of a creator's accounts get the "reconnect YouTube" prompt.
 *
 * The rule itself is lib/providers/youtube-rollout.ts
 * (`shouldPromptYouTubeDirectReconnect`); this adds the one fact it needs from
 * the database in `quota` mode: did this Post for Me YouTube account hit the
 * shared daily limit in the last {@link YOUTUBE_SHARED_QUOTA_PROMPT_DAYS} days?
 *
 * The evidence is the PostLog line every publish path writes for that failure.
 * It carries Google's own limit name, `Video Uploads per day`, verbatim (the
 * PFM error body, and the Google body on the direct path). The scan starts from
 * the account's PostTargets (indexed on connectedAccountId) and asks PostLog
 * per post (indexed on scheduledPostId), so it never walks the log table.
 *
 * `off` costs no query at all.
 */
import { subDays } from "date-fns";
import { prisma } from "@/lib/prisma";
import {
  YOUTUBE_SHARED_QUOTA_PROMPT_DAYS,
  shouldPromptYouTubeDirectReconnect,
  youtubeDirectRolloutMode,
  type YouTubeDirectRolloutMode,
} from "@/lib/providers/youtube-rollout";

/** Google's name for the limit, present in every shared-quota failure line. */
export const SHARED_QUOTA_LOG_MARKER = "Video Uploads per day";

export async function youtubeDirectPromptAccountIds(
  accounts: ReadonlyArray<{ id: string; platform: string; provider: string }>,
  mode: YouTubeDirectRolloutMode = youtubeDirectRolloutMode(),
  now: Date = new Date(),
): Promise<Set<string>> {
  // `true` here asks "could it EVER prompt?" — provider, platform and mode only.
  const candidates = accounts.filter((a) =>
    shouldPromptYouTubeDirectReconnect(a, true, mode),
  );
  if (candidates.length === 0) return new Set();
  if (mode === "all") return new Set(candidates.map((a) => a.id));

  const hit = await prisma.postTarget.findMany({
    where: {
      connectedAccountId: { in: candidates.map((a) => a.id) },
      scheduledPost: {
        logs: {
          some: {
            createdAt: { gte: subDays(now, YOUTUBE_SHARED_QUOTA_PROMPT_DAYS) },
            message: { contains: SHARED_QUOTA_LOG_MARKER },
          },
        },
      },
    },
    select: { connectedAccountId: true },
    distinct: ["connectedAccountId"],
  });
  return new Set(hit.map((t) => t.connectedAccountId));
}

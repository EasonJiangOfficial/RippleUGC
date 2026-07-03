/**
 * Daily per-creator Discord digest sweep — runs on its own morning cron tick
 * (worker/index.ts, 08:00 UTC), under its own Redis lock so a digest failure
 * can't abort the roadmap/to-do reminder tick.
 *
 * For every BrandMembership with discordDigestEnabled = true, in a community OR
 * brand org (both are role=BRAND users sharing BrandMembership), we:
 *   1. resolve that org's Discord connection ONCE (CampaignMessaging on the
 *      org's master campaign; decrypt the bot token) — skip the whole org if it
 *      isn't connected;
 *   2. for each enabled member: build their digest (views / videos / to-dos /
 *      roadmap), ALWAYS record today's cumulative-views snapshot (so tomorrow's
 *      "+X since yesterday" delta stays continuous even on a quiet/failed day),
 *      and — only when there's something to say — send it to the member's
 *      private channel (CreatorApprovalChannel mapping, else the org's fallback
 *      channel) and stamp the per-day idempotency marker.
 *
 * Idempotency: discordDigestSentDay (dayIndex of the last SUCCESSFUL send) is
 * stamped ONLY after a clean send, so a Discord error / missing channel retries
 * on the next tick; the snapshot upsert is idempotent on (creatorId, day). The
 * Redis lock (safeWithCronLock) keeps the sweep on one replica.
 *
 * Money-safe by construction: the digest is views/videos/to-dos/roadmap only —
 * never earnings — so it's safe for community members with no org-kind branch.
 */
import { prisma } from "@/lib/prisma";
import { sendDigestMessage } from "@/lib/messaging/discord";
import {
  buildCreatorDigest,
  formatDigestEmbed,
  dayIndex,
  resolveOrgDiscordConnection,
  resolveDigestChannelId,
} from "@/lib/community/discord-digest";

/** Safety cap on sends per run (scale is small; guards against a runaway). */
export const DIGEST_SENDS_PER_RUN_CAP = 1000;

export interface DailyDiscordDigestSummary {
  sent: number;
  skipped: number;
  errors: number;
}

export interface RunDailyDiscordDigestOptions {
  /**
   * Bypass the per-day idempotency skip (discordDigestSentDay === today) so a
   * manual "send now" actually re-delivers even after the cron already sent
   * today. The snapshot + sentDay stamp are still written. Default false → the
   * cron's once-a-day behavior is preserved byte-for-byte.
   */
  force?: boolean;
  /**
   * Scope the sweep to a SINGLE org (used by the manual per-org trigger so one
   * caller can never fan out sends across other orgs). Omit → all orgs (cron).
   */
  brandId?: string;
}

export async function runDailyDiscordDigest(
  now: Date = new Date(),
  { force = false, brandId: scopeToBrandId }: RunDailyDiscordDigestOptions = {},
): Promise<DailyDiscordDigestSummary> {
  const todayDay = dayIndex(now);
  let sent = 0;
  let skipped = 0;
  let errors = 0;

  const memberships = await prisma.brandMembership.findMany({
    where: {
      discordDigestEnabled: true,
      ...(scopeToBrandId ? { brandId: scopeToBrandId } : {}),
    },
    // Least-recently-served first (never-sent = null sorts first): under sustained
    // per-run-cap pressure this guarantees eventual delivery instead of always
    // starving the tail of an arbitrary order.
    orderBy: [{ discordDigestSentDay: { sort: "asc", nulls: "first" } }],
    select: { brandId: true, creatorId: true, discordDigestSentDay: true },
  });
  if (memberships.length === 0) return { sent: 0, skipped: 0, errors: 0 };

  // Group by org so the Discord connection resolves once per brandId.
  const byBrand = new Map<string, typeof memberships>();
  for (const m of memberships) {
    const list = byBrand.get(m.brandId) ?? [];
    list.push(m);
    byBrand.set(m.brandId, list);
  }

  for (const [brandId, list] of byBrand) {
    // Fully out of budget → count this org's members as deferred (fair ordering
    // means they'll be first next run) and skip the connection query.
    if (sent >= DIGEST_SENDS_PER_RUN_CAP) {
      skipped += list.length;
      continue;
    }

    const conn = await resolveOrgDiscordConnection(brandId);
    if (!conn) {
      // Org has digests enabled on some members but no usable Discord connection
      // — skip (don't stamp; retries once they connect).
      skipped += list.length;
      continue;
    }
    // Brand orgs scope views to their own campaigns (never disclose a creator's
    // reach on OTHER brands) and get no delta; community orgs stay global + snapshot.
    const scopeBrandId = conn.isCommunity ? undefined : brandId;

    for (const m of list) {
      // `force` (manual "send now") bypasses the once-a-day skip so an already-
      // sent creator re-delivers; the cron leaves force=false → unchanged.
      if (!force && m.discordDigestSentDay === todayDay) {
        skipped++;
        continue;
      }
      // Per-member cap (a single large org can't overshoot past the boundary).
      if (sent >= DIGEST_SENDS_PER_RUN_CAP) {
        skipped++;
        continue;
      }
      try {
        const data = await buildCreatorDigest({ brandId, creatorId: m.creatorId, now, scopeBrandId });

        // Advance today's cumulative-views baseline, idempotent on (creatorId,
        // day). COMMUNITY only (the snapshot holds the global total; brand
        // digests are scoped + delta-less, so they never touch it). Only ever
        // called on a QUIET day (nothing to lose) or AFTER a delivered digest —
        // never before a send that might fail, so a failed / undeliverable day
        // never folds its view gain away from the next digest.
        const advanceSnapshot = () =>
          prisma.creatorViewSnapshot.upsert({
            where: { creatorId_day: { creatorId: m.creatorId, day: todayDay } },
            create: { creatorId: m.creatorId, day: todayDay, totalViews: data.totalViews },
            update: { totalViews: data.totalViews },
          });

        if (!data.hasContent) {
          // Quiet day (no new views/videos/to-dos/roadmap) → advance the baseline
          // and skip the send.
          if (conn.isCommunity) await advanceSnapshot();
          skipped++;
          continue;
        }

        const channelId = await resolveDigestChannelId(conn, m.creatorId);
        if (!channelId) {
          // Enabled but no channel mapped and no fallback — skip WITHOUT touching
          // the baseline or marker, so it sends (with the full delta) once the
          // leader maps a channel.
          skipped++;
          continue;
        }

        // Atomically claim today BEFORE sending so a concurrent tick (a cron-lock
        // expiry, or a manual runDailyDiscordDigest racing the 08:00 cron) can't
        // also send. NULL-safe: a never-sent (null) row must claim too. The Redis
        // cron lock is the primary guard; this is defense in depth.
        const claim = await prisma.brandMembership.updateMany({
          where: {
            brandId,
            creatorId: m.creatorId,
            // `force` claims regardless of today's marker (a manual re-send is
            // intentional); the cron keeps the once-a-day NULL-safe guard.
            ...(force
              ? {}
              : {
                  OR: [
                    { discordDigestSentDay: null },
                    { discordDigestSentDay: { not: todayDay } },
                  ],
                }),
          },
          data: { discordDigestSentDay: todayDay },
        });
        if (claim.count === 0) {
          // Another tick won the claim — don't double-send.
          skipped++;
          continue;
        }

        try {
          const embed = formatDigestEmbed(data, conn.orgName, now);
          await sendDigestMessage({ botAccessToken: conn.botToken, channelId }, embed);
          // Advance the baseline ONLY after the digest is delivered (community only).
          if (conn.isCommunity) await advanceSnapshot();
          sent++;
        } catch (sendErr) {
          // Release the claim so the next tick retries with the baseline intact.
          await prisma.brandMembership.updateMany({
            where: { brandId, creatorId: m.creatorId, discordDigestSentDay: todayDay },
            data: { discordDigestSentDay: null },
          });
          throw sendErr;
        }
      } catch (err) {
        // Per-member isolation: one failure never aborts the sweep.
        errors++;
        console.error(
          `[discord-digest] failed for creator ${m.creatorId} in org ${brandId}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  }

  return { sent, skipped, errors };
}

import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { resolveOrgDiscordConnection } from "@/lib/community/discord-digest";
import { buildLeaderboardEmbed, getLeaderboardSlot, loadDiscordLeaderboard } from "@/lib/community/discord-leaderboard";
import { fetchChannel, postChannelEmbed } from "@/lib/discord/rest";
import { loadLeaderboardCommunityLogo, renderDiscordLeaderboardImage } from "@/lib/community/discord-leaderboard-image";
import { isMemberBlockHidden } from "@/lib/org/member-blocks";

const RETRY_AFTER_MS = 45_000;
// Discord's enforced nonce is only remembered for a few minutes. Do not
// attempt a late replay when an earlier request might already have landed.
const NONCE_WINDOW_MS = 120_000;
const MAX_ATTEMPTS_PER_TICK = 24;
const IMAGE_FILENAME = "creator-leaderboard.png";
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
// One housekeeping runner normally owns the sweep. Keep its other channels
// quiet too when Discord asks the shared bot to stop.
let globalBackoffUntil = 0;

const select = {
  id: true,
  guildId: true,
  leaderboardGuildId: true,
  leaderboardChannelId: true,
  leaderboardConfiguredAt: true,
  leaderboardDeliverySlot: true,
  leaderboardDeliveryState: true,
  leaderboardAttemptedAt: true,
  updatedAt: true,
  campaign: {
    select: {
      userId: true,
      brandId: true,
      brand: { select: { showMemberCommunityAnalytics: true, hiddenMemberBlocks: true, brandLogo: true } },
    },
  },
} satisfies Prisma.CampaignMessagingSelect;
type Candidate = Prisma.CampaignMessagingGetPayload<{ select: typeof select }>;

function canAttempt(candidate: Candidate, slot: Date, now: Date): boolean {
  const day = slot.toISOString().slice(0, 10);
  if (!candidate.leaderboardConfiguredAt || candidate.leaderboardConfiguredAt > slot) return false;
  if (!candidate.leaderboardDeliverySlot || candidate.leaderboardDeliverySlot < day) return true;
  if (candidate.leaderboardDeliverySlot !== day) return false;
  const first = candidate.leaderboardAttemptedAt;
  // For a definite 429, AttemptedAt carries the earliest allowed retry time.
  if (candidate.leaderboardDeliveryState === "RETRY") return !!first && first <= now;
  if (candidate.leaderboardDeliveryState !== "SENDING") return false;
  return !!first &&
    now.getTime() - first.getTime() < NONCE_WINDOW_MS &&
    now.getTime() - candidate.updatedAt.getTime() >= RETRY_AFTER_MS;
}

function deliveryNonce(communityId: string, channelId: string, day: string): string {
  return createHash("sha256").update(`discord-leaderboard:${communityId}:${channelId}:${day}`).digest("hex").slice(0, 25);
}

export async function runDiscordLeaderboards(clock: () => Date = () => new Date()) {
  const result = { sent: 0, errors: 0 };
  const tickTime = clock();
  const slot = getLeaderboardSlot(tickTime);
  if (!slot || tickTime.getTime() < globalBackoffUntil) return result;
  const day = slot.toISOString().slice(0, 10);
  const candidates = await prisma.campaignMessaging.findMany({
    where: {
      platform: "DISCORD",
      guildId: { not: null },
      leaderboardChannelId: { not: null },
      leaderboardConfiguredAt: { lte: slot },
      campaign: { archivedAt: null, brand: { role: "BRAND", orgType: "COMMUNITY" } },
      OR: [
        { leaderboardDeliverySlot: null },
        { leaderboardDeliverySlot: { lt: day } },
        {
          leaderboardDeliverySlot: day,
          leaderboardDeliveryState: "SENDING",
          leaderboardAttemptedAt: { gt: new Date(tickTime.getTime() - NONCE_WINDOW_MS) },
        },
        { leaderboardDeliverySlot: day, leaderboardDeliveryState: "RETRY", leaderboardAttemptedAt: { lte: tickTime } },
      ],
    },
    select,
    orderBy: [{ leaderboardAttemptedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
  });

  let attempts = 0;
  for (const candidate of candidates) {
    if (attempts >= MAX_ATTEMPTS_PER_TICK) break;
    const { guildId, leaderboardChannelId: channelId } = candidate;
    const { brandId, brand, userId } = candidate.campaign;
    const now = clock();
    if (
      !brandId || userId !== brandId || !brand ||
      isMemberBlockHidden(brand, "dashboard") || isMemberBlockHidden(brand, "leaderboard") ||
      !guildId || guildId !== candidate.leaderboardGuildId || !channelId ||
      getLeaderboardSlot(now)?.getTime() !== slot.getTime() ||
      !canAttempt(candidate, slot, now)
    ) continue;

    // These conditions are rechecked on the write and again immediately
    // before the POST. A reconnect, retarget, archive, or hide wins if it has
    // already committed; a Discord request already in flight can't be recalled.
    const orgScope = {
      role: "BRAND",
      orgType: "COMMUNITY",
      showMemberCommunityAnalytics: true,
      brandLogo: brand.brandLogo,
      hiddenMemberBlocks: { equals: brand.hiddenMemberBlocks },
    } satisfies Prisma.UserWhereInput;
    const campaignScope = { userId: brandId, brandId, archivedAt: null, brand: orgScope };
    const scope: Prisma.CampaignMessagingWhereInput = {
      id: candidate.id,
      platform: "DISCORD",
      guildId,
      leaderboardGuildId: guildId,
      leaderboardChannelId: channelId,
      leaderboardConfiguredAt: candidate.leaderboardConfiguredAt,
      campaign: campaignScope,
    };
    const previous = {
      ...scope,
      updatedAt: candidate.updatedAt,
      leaderboardDeliverySlot: candidate.leaderboardDeliverySlot,
      leaderboardDeliveryState: candidate.leaderboardDeliveryState,
    };
    const replay = candidate.leaderboardDeliverySlot === day && candidate.leaderboardDeliveryState === "SENDING";

    try {
      const connection = await resolveOrgDiscordConnection(brandId);
      if (connection?.messagingId !== candidate.id || connection.guildId !== guildId) continue;
      attempts++;

      const channel = await fetchChannel(connection.botToken, channelId);
      if (!channel.ok && channel.failure.kind === "rate_limited") {
        const retryAt = clock().getTime() + channel.failure.retryAfterMs;
        if (!replay) {
          await prisma.campaignMessaging.updateMany({
            where: previous,
            data: {
              leaderboardDeliverySlot: day,
              leaderboardDeliveryState: "RETRY",
              leaderboardAttemptedAt: new Date(retryAt),
            },
          });
        }
        result.errors++;
        if (channel.failure.global) {
          globalBackoffUntil = retryAt;
          break;
        }
        continue;
      }
      if (!channel.ok && channel.failure.kind === "unavailable") {
        result.errors++;
        continue; // No message was attempted. A later tick can re-check the channel.
      }
      if (!channel.ok || channel.value.id !== channelId || channel.value.guild_id !== guildId ||
          (channel.value.type !== 0 && channel.value.type !== 5)) {
        // On replay the previous send may have succeeded, even if the channel
        // is now inaccessible. Leave that outcome unconfirmed.
        if (!replay) {
          await prisma.campaignMessaging.updateMany({
            where: previous,
            data: {
              leaderboardDeliverySlot: day,
              leaderboardDeliveryState: "FAILED",
              leaderboardAttemptedAt: clock(),
            },
          });
        }
        result.errors++;
        continue;
      }

      const [ranked, logo] = await Promise.all([
        loadDiscordLeaderboard(brandId, slot),
        loadLeaderboardCommunityLogo(brandId, brand.brandLogo),
      ]);
      const bytes = await renderDiscordLeaderboardImage(connection.orgName, ranked, slot, logo);
      if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) throw new Error("Leaderboard image outside upload bounds");
      const embed = {
        ...buildLeaderboardEmbed(connection.orgName, ranked, slot),
        image: { url: `attachment://${IMAGE_FILENAME}` },
      };
      const stamp = clock();
      if (getLeaderboardSlot(stamp)?.getTime() !== slot.getTime() || !canAttempt(candidate, slot, stamp)) continue;
      // A member may have left while their avatar was loading. Check every
      // ranked creator again, both when claiming and just before sending.
      const rankedCampaign = {
        ...campaignScope,
        brand: {
          ...orgScope,
          AND: ranked.map(({ creatorId }) => ({ brandMembers: { some: { creatorId } } })),
        },
      };
      const claim = await prisma.campaignMessaging.updateMany({
        where: { ...previous, campaign: rankedCampaign },
        data: {
          updatedAt: stamp,
          leaderboardDeliverySlot: day,
          leaderboardDeliveryState: "SENDING",
          leaderboardAttemptedAt: replay ? candidate.leaderboardAttemptedAt : stamp,
        },
      });
      if (claim.count !== 1) continue;

      const claimed = {
        ...scope,
        updatedAt: stamp,
        leaderboardDeliverySlot: day,
        leaderboardDeliveryState: "SENDING",
      };
      const stillAllowed = await prisma.campaignMessaging.findFirst({
        where: { ...claimed, campaign: rankedCampaign },
        select: { id: true },
      });
      if (!stillAllowed) {
        // No POST was attempted by this claim. Only release a fresh claim;
        // a replay may still be recovering an earlier accepted message.
        if (!replay) {
          await prisma.campaignMessaging.updateMany({
            where: { id: candidate.id, updatedAt: stamp, leaderboardDeliverySlot: day, leaderboardDeliveryState: "SENDING" },
            data: {
              leaderboardDeliverySlot: candidate.leaderboardDeliverySlot,
              leaderboardDeliveryState: candidate.leaderboardDeliveryState,
              leaderboardAttemptedAt: candidate.leaderboardAttemptedAt,
            },
          });
        }
        continue;
      }
      const beforeSend = clock();
      if (getLeaderboardSlot(beforeSend)?.getTime() !== slot.getTime() ||
          (replay && beforeSend.getTime() - candidate.leaderboardAttemptedAt!.getTime() >= NONCE_WINDOW_MS)) continue;
      const response = await postChannelEmbed(connection.botToken, channelId, embed, deliveryNonce(brandId, channelId, day), {
        file: { filename: IMAGE_FILENAME, bytes, contentType: "image/png" },
      });
      if (response.ok) {
        result.sent++;
        await prisma.campaignMessaging.updateMany({
          where: claimed,
          data: { leaderboardDeliveryState: "SENT", leaderboardLastSentAt: clock() },
        });
      } else {
        result.errors++;
        if (response.failure.kind === "rate_limited" && !replay) {
          // A rejected request did not post. Honor Retry-After even when it
          // extends beyond the nonce window used for ambiguous outcomes.
          await prisma.campaignMessaging.updateMany({
            where: claimed,
            data: {
              leaderboardDeliveryState: "RETRY",
              leaderboardAttemptedAt: new Date(clock().getTime() + response.failure.retryAfterMs),
            },
          });
        } else if (!replay && (response.failure.kind !== "unavailable" ||
            (response.failure.status !== undefined && response.failure.status >= 400 && response.failure.status < 500))) {
          await prisma.campaignMessaging.updateMany({
            where: claimed,
            data: { leaderboardDeliveryState: "FAILED" },
          });
        }
        if (response.failure.kind === "rate_limited" && response.failure.global) {
          globalBackoffUntil = clock().getTime() + response.failure.retryAfterMs;
          break;
        }
      }
    } catch {
      // Other communities can still deliver. Do not log creator data or tokens.
      result.errors++;
      console.error("[discord-leaderboard] Delivery sweep failed for a configured community");
    }
  }
  return result;
}

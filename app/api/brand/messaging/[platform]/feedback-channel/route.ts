/**
 * Shared feedback channel — brand-only (Auto Feedback).
 *
 *   GET /api/brand/messaging/[platform]/feedback-channel
 *         → { connected, feedbackChannelId, feedbackChannelName }
 *   PUT /api/brand/messaging/[platform]/feedback-channel
 *         body { channelId, channelName? }   → set the shared channel
 *         body { channelId: null }           → turn community posting off
 *
 * When set, every rejection WITH a reason also posts a bot message to this
 * channel (lib/messaging/feedback.ts) so the whole campaign community can
 * learn from the brand's feedback. Off (null) by default.
 *
 * Authorization (IDOR-safe, R4): brand owner / team member ONLY
 * (requireBrandSession). A creator gets 403. The connection is resolved via
 * the brand's OWN master campaign — request data can never pick the target
 * brand or another brand's connection.
 *
 * ⚠️ Scoping the ROW to the brand is NOT enough on Discord: the row's
 * botAccessToken is the SAME static shared bot that sits in every customer's
 * guild, so a caller-supplied snowflake from a FOREIGN guild would still be
 * deliverable — the shared bot posting attacker-authored text into another
 * tenant's server. So the CHANNEL is validated too, via the one shared
 * predicate (lib/messaging/channel-guard.ts), before it is ever persisted.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { routeHandler } from "@/lib/api/json-boundary";
import { findChannelScopeViolation } from "@/lib/messaging/channel-guard";
import {
  isSoftwareFeatureEligible,
  EFFECTIVE_PLAN_SELECT,
  type EffectivePlanUser,
} from "@/lib/plan";

type Platform = "DISCORD" | "SLACK";

function parsePlatform(raw: string): Platform | null {
  const upper = raw.toUpperCase();
  return upper === "DISCORD" || upper === "SLACK" ? (upper as Platform) : null;
}

/**
 * MAX+ gate for ENABLING the shared feedback channel. Auto-feedback via
 * Discord/Slack is marketed as a MAX capability (lib/plan-features.ts),
 * so a below-MAX brand must not be able to turn it on. `requireBrandSession`
 * yields the OWNING brand user's id (brandId) — never a session plan — so the
 * plan is resolved from that user, not the (possibly team-member) caller. The
 * brand user is the master campaign's owner (userId == brandId). Returns a 403
 * response when blocked, or null when the brand may proceed.
 *
 * ⚠️ 2026-08 — WIDENED FROM MAX-ONLY TO PRO-OR-ABOVE (owner: PRO and MAX must
 * have the same feature access; both tiers currently sit on the same legacy
 * $49/mo plan). Its SEND-TIME twin, lib/messaging/feedback.ts, moved in the
 * same commit — the two must never disagree, or a brand enables a channel that
 * silently never posts. FREE and LITE are still refused.
 *
 * ⚠️ 2026-08-15 — WIDENED AGAIN, TO LITE, and again in lockstep with the
 * send-time twin. Owner: *"give LITE everything except boosted."* Auto-feedback
 * is a webhook post — pure software, zero credits on any tier, no human — so it
 * falls on the SOFTWARE side of the line the ruling draws. FREE is still
 * refused. (This was NOT on the owner's explicit list; see the row comment in
 * lib/plan-features.ts for why it was included anyway and what the revert is.)
 *
 * ⚠️ 2026-08-14 — `isSoftwareFeatureEligible`, NOT `isProTierPlan(effectivePlan(...))`.
 * Auto-feedback is not one of the trial's three capabilities (auto-posting,
 * auto-warmup, auto-editing), so a trial-funded brand resolving to MAX must
 * still be refused here even though its effective plan reads MAX. See
 * lib/plan-entitlement.ts.
 */
async function requireSoftwareFeatureBrand(brandId: string): Promise<NextResponse | null> {
  const brandUser = await prisma.user.findUnique({
    where: { id: brandId },
    select: EFFECTIVE_PLAN_SELECT,
  });
  if (!brandUser || !isSoftwareFeatureEligible(brandUser as EffectivePlanUser)) {
    return NextResponse.json(
      {
        error:
          "Auto-feedback via Discord & Slack needs a paid plan. Upgrade to access it.",
      },
      { status: 403 },
    );
  }
  return null;
}

/**
 * Resolve the brand's connection for a platform (id + current value + the
 * bot credentials the channel guard needs to list this workspace's channels).
 */
async function resolveConnection(brandId: string, platform: Platform) {
  return prisma.campaignMessaging.findFirst({
    where: { platform, campaign: { brandId, userId: brandId } },
    select: {
      id: true,
      feedbackChannelId: true,
      feedbackChannelName: true,
      guildId: true,
      botAccessToken: true,
      slackBotToken: true,
    },
  });
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ platform: string }> },
): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { platform: rawPlatform } = await params;
  const platform = parsePlatform(rawPlatform);
  if (!platform) {
    return NextResponse.json({ error: "Unknown platform" }, { status: 400 });
  }

  const connection = await resolveConnection(brandId, platform);
  if (!connection) {
    return NextResponse.json({
      connected: false,
      feedbackChannelId: null,
      feedbackChannelName: null,
    });
  }
  return NextResponse.json({
    connected: true,
    feedbackChannelId: connection.feedbackChannelId,
    feedbackChannelName: connection.feedbackChannelName,
  });
}

async function putHandler(
  req: NextRequest,
  { params }: { params: Promise<{ platform: string }> },
): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { platform: rawPlatform } = await params;
  const platform = parsePlatform(rawPlatform);
  if (!platform) {
    return NextResponse.json({ error: "Unknown platform" }, { status: 400 });
  }

  // Boundary validation: channelId must be a non-empty string (set) or null
  // (clear). channelName is an optional display label.
  const body = (await req.json().catch(() => null)) as {
    channelId?: unknown;
    channelName?: unknown;
  } | null;
  if (!body || typeof body !== "object" || !("channelId" in body)) {
    return NextResponse.json(
      { error: "channelId is required (string to set, null to turn off)" },
      { status: 400 },
    );
  }
  const rawChannelId = body.channelId;
  if (
    rawChannelId !== null &&
    (typeof rawChannelId !== "string" || rawChannelId.trim().length === 0)
  ) {
    return NextResponse.json(
      { error: "channelId must be a non-empty string or null" },
      { status: 400 },
    );
  }
  const channelId = rawChannelId === null ? null : rawChannelId.trim();
  const channelName =
    channelId !== null && typeof body.channelName === "string"
      ? body.channelName
      : null;

  // Plan gate: ENABLING the shared feedback channel is a marketed PRO+ feature.
  // Turning it OFF (channelId === null) stays ungated so a downgraded brand can
  // always remove a channel it can no longer use. The gate runs BEFORE the
  // connection lookup so a below-PRO brand can't probe whether a platform is
  // connected via a 404-vs-403 distinction.
  if (channelId !== null) {
    const denied = await requireSoftwareFeatureBrand(brandId);
    if (denied) return denied;
  }

  const connection = await resolveConnection(brandId, platform);
  if (!connection) {
    return NextResponse.json(
      { error: `No ${platform} workspace connected` },
      { status: 404 },
    );
  }

  // Cross-tenant write guard: a channel id is caller-supplied, and on Discord
  // the sending token is the SHARED bot, so a snowflake from ANY guild the bot
  // is in would otherwise be persisted and later posted to. Require the channel
  // to be one this connection's own bot can see. Fails closed (400 unknown /
  // not connected, 502 unverifiable) — never persist an unverified channel.
  if (channelId !== null) {
    const violation = await findChannelScopeViolation(
      platform,
      connection,
      channelId,
      "brand/messaging/[platform]/feedback-channel",
    );
    if (violation) {
      return NextResponse.json(
        { error: violation.error },
        { status: violation.status },
      );
    }
  }

  await prisma.campaignMessaging.update({
    where: { id: connection.id },
    data: {
      feedbackChannelId: channelId,
      feedbackChannelName: channelId === null ? null : channelName,
    },
  });

  return NextResponse.json({
    ok: true,
    feedbackChannelId: channelId,
    feedbackChannelName: channelId === null ? null : channelName,
  });
}

export const PUT = routeHandler("brand/messaging/[platform]/feedback-channel PUT", putHandler);

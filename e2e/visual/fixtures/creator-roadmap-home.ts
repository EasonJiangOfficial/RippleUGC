/**
 * Visual-verification fixtures — the creator roadmap's permanent home
 * (#creator-roadmap-home, 2026-08-15).
 *
 * Plain objects only, NEVER a query: `.env.local` in this repo points at the
 * PRODUCTION database (see e2e/visual/README.md).
 *
 * ⚠️ BUILT BY THE REAL BUILDER, NOT HAND-WRITTEN. `buildCreatorOnboardingRoadmap`
 * is pure and client-safe (no Prisma, no plan server deps), so the fixture is
 * SIGNALS in and the product's own roadmap out. A hand-typed roadmap object
 * would be a second copy of the step copy, the ordering, the percentage maths
 * and the `nextStep` rule — i.e. a harness that keeps screenshotting a UI the
 * product no longer ships, which is the exact failure e2e/visual/README.md
 * warns about. Change a step's wording in the builder and these captures move
 * with it.
 *
 * TWO STATES, because the bug was about the second one:
 *
 *  · `outstanding` — a creator part-way through. This is the state the inline
 *    card already handled, captured here to prove the page did not regress it.
 *    Deliberately the FULLEST version of it: Discord configured and unjoined,
 *    so the join panel renders and the page is judged at its tallest.
 *
 *  · `complete` — every step done. This is the state that rendered NOTHING
 *    anywhere in the product (`if (complete && !alwaysShow) return null`), and
 *    is why the owner could not find his roadmap. The capture is the evidence
 *    that the page now says "you're all set" and keeps the record of the steps.
 */
import {
  buildCreatorOnboardingRoadmap,
  type CreatorDiscordJoinGateView,
  type CreatorOnboardingRoadmap,
  type CreatorOnboardingSignals,
} from "@/lib/creator/onboarding-roadmap-shared";

/** A definitive "you are not in the guild" — user-actionable, not an outage. */
const NOT_JOINED: CreatorDiscordJoinGateView = {
  allowed: false,
  reason: "not_in_guild",
  message: "Join the Ripple Discord and we'll open your two private channels.",
  joinUrl: "https://discord.gg/ripple",
  actionLabel: "Join the Discord",
  userActionable: true,
  channels: "pending",
  channelMessage: null,
};

const JOINED: CreatorDiscordJoinGateView = {
  allowed: true,
  reason: "ok",
  message: "You're in.",
  joinUrl: "https://discord.gg/ripple",
  actionLabel: "Open Discord",
  userActionable: false,
  channels: "ready",
  channelMessage: null,
};

/**
 * Part-way through: a campaign exists, nothing else. The partner-call step is
 * left un-required (no boosted campaign) so this reads as the ordinary creator
 * path rather than the boosted one.
 */
const OUTSTANDING_SIGNALS: CreatorOnboardingSignals = {
  campaignCount: 1,
  accountCount: 0,
  plannedPostCount: 0,
  publishedPostCount: 0,
  discordJoinConfigured: true,
  discordJoined: false,
  discord: NOT_JOINED,
};

/** Everything done — the owner's own state, and the one that rendered nothing. */
const COMPLETE_SIGNALS: CreatorOnboardingSignals = {
  campaignCount: 3,
  accountCount: 2,
  plannedPostCount: 14,
  publishedPostCount: 6,
  discordJoinConfigured: true,
  discordJoined: true,
  discord: JOINED,
};

export const creatorRoadmapHomeFixtures: Record<
  "outstanding" | "complete",
  CreatorOnboardingRoadmap
> = {
  outstanding: buildCreatorOnboardingRoadmap(OUTSTANDING_SIGNALS, "PRO"),
  complete: buildCreatorOnboardingRoadmap(COMPLETE_SIGNALS, "PRO"),
};

/**
 * PATCH /api/user/profile
 * Update the current user's name.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { getMarketplaceAbout } from "@/lib/marketplace/public-about";
import { z } from "zod";

/**
 * Normalize a nullable string field to a persisted value: an empty/blank string
 * (or explicit null) becomes `null`, so the About fields never store `""` — the
 * community creator-list treats a blank About as "no About", so persisting an
 * empty string would masquerade as content (CR-6 "add real blankToNull").
 */
function blankToNull(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

// All fields are optional — the client may PATCH `{ name }`, just the email
// prefs, the creator About, or any combination. `.refine` rejects an empty body
// so a bug on the client doesn't silently no-op without surfacing.
//
// `creatorHeadline`/`creatorBio` are CREATOR-OWNED (self-scoped, edited only by
// the account owner — a leader can NEVER write a member's About). Length caps
// mirror the DB columns (VarChar 160 / 1000); `.nullable()` lets the client
// clear a field to null.
const updateSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    creatorHeadline: z.string().trim().max(160).nullable().optional(),
    creatorBio: z.string().trim().max(1000).nullable().optional(),
    emailOnPostSuccess: z.boolean().optional(),
    emailOnPostFailure: z.boolean().optional(),
    emailOnPostReminder: z.boolean().optional(),
    emailOnCreatorAlerts: z.boolean().optional(),
    emailOnPerformance: z.boolean().optional(),
    autoLoadTrendingFormats: z.boolean().optional(),
    // Dashboard-blocks self-hide (2026-07-17) — mirrors the org-level
    // showMemberDashboardRoadmap/Todos toggles but scoped to just this
    // creator's own /dashboard. See lib/creator/dashboard-block-visibility.ts.
    hideDashboardRoadmap: z.boolean().optional(),
    hideDashboardTodos: z.boolean().optional(),
    // The creator's own auto-editing switch (2026-08-18). Default TRUE in the
    // column; turning it off removes the clips hand-off from every composer
    // and planner surface. Visibility only — never a permission.
    autoEditingEnabled: z.boolean().optional(),
    // Permanent cross-device dismissal of the sidebar Join Discord promo
    // card (components/layout/JoinDiscordCard.tsx) — write-once true, never
    // sent back to false by any client surface today.
    joinDiscordDismissed: z.boolean().optional(),
    // Permanent cross-device dismissal of the dismissible app-shell
    // banners (lib/hooks/useBannerDismissal.ts). Same write-once-true shape
    // as joinDiscordDismissed above; presentation only — neither flag touches
    // account health or any posting predicate.
    postingPausedBannerDismissed: z.boolean().optional(),
    reconnectBannerDismissed: z.boolean().optional(),
    platformDegradedBannerDismissed: z.boolean().optional(),
    tiktokBusinessBannerDismissed: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.creatorHeadline !== undefined ||
      v.creatorBio !== undefined ||
      v.emailOnPostSuccess !== undefined ||
      v.emailOnPostFailure !== undefined ||
      v.emailOnPostReminder !== undefined ||
      v.emailOnCreatorAlerts !== undefined ||
      v.emailOnPerformance !== undefined ||
      v.autoLoadTrendingFormats !== undefined ||
      v.hideDashboardRoadmap !== undefined ||
      v.hideDashboardTodos !== undefined ||
      v.autoEditingEnabled !== undefined ||
      v.joinDiscordDismissed !== undefined ||
      v.postingPausedBannerDismissed !== undefined ||
      v.reconnectBannerDismissed !== undefined ||
      v.platformDegradedBannerDismissed !== undefined ||
      v.tiktokBusinessBannerDismissed !== undefined,
    { message: "No fields to update" },
  );

export async function PATCH(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 }
    );
  }

  // Build a partial update — only the fields actually present in the body
  // are touched, so a name-only PATCH doesn't reset email prefs and vice
  // versa.
  const data: {
    name?: string;
    creatorHeadline?: string | null;
    creatorBio?: string | null;
    emailOnPostSuccess?: boolean;
    emailOnPostFailure?: boolean;
    emailOnPostReminder?: boolean;
    emailOnCreatorAlerts?: boolean;
    emailOnPerformance?: boolean;
    autoLoadTrendingFormats?: boolean;
    hideDashboardRoadmap?: boolean;
    hideDashboardTodos?: boolean;
    autoEditingEnabled?: boolean;
    joinDiscordDismissed?: boolean;
    postingPausedBannerDismissed?: boolean;
    reconnectBannerDismissed?: boolean;
    platformDegradedBannerDismissed?: boolean;
    tiktokBusinessBannerDismissed?: boolean;
  } = {};
  if (parsed.data.name !== undefined) data.name = parsed.data.name;
  // Persist the creator About with real blank→null normalization (never "").
  if (parsed.data.creatorHeadline !== undefined)
    data.creatorHeadline = blankToNull(parsed.data.creatorHeadline);
  if (parsed.data.creatorBio !== undefined)
    data.creatorBio = blankToNull(parsed.data.creatorBio);
  if (parsed.data.emailOnPostSuccess !== undefined)
    data.emailOnPostSuccess = parsed.data.emailOnPostSuccess;
  if (parsed.data.emailOnPostFailure !== undefined)
    data.emailOnPostFailure = parsed.data.emailOnPostFailure;
  if (parsed.data.emailOnPostReminder !== undefined)
    data.emailOnPostReminder = parsed.data.emailOnPostReminder;
  if (parsed.data.emailOnCreatorAlerts !== undefined)
    data.emailOnCreatorAlerts = parsed.data.emailOnCreatorAlerts;
  if (parsed.data.emailOnPerformance !== undefined)
    data.emailOnPerformance = parsed.data.emailOnPerformance;
  if (parsed.data.autoLoadTrendingFormats !== undefined)
    data.autoLoadTrendingFormats = parsed.data.autoLoadTrendingFormats;
  if (parsed.data.hideDashboardRoadmap !== undefined)
    data.hideDashboardRoadmap = parsed.data.hideDashboardRoadmap;
  if (parsed.data.hideDashboardTodos !== undefined)
    data.hideDashboardTodos = parsed.data.hideDashboardTodos;
  if (parsed.data.autoEditingEnabled !== undefined)
    data.autoEditingEnabled = parsed.data.autoEditingEnabled;
  if (parsed.data.joinDiscordDismissed !== undefined)
    data.joinDiscordDismissed = parsed.data.joinDiscordDismissed;
  if (parsed.data.postingPausedBannerDismissed !== undefined)
    data.postingPausedBannerDismissed = parsed.data.postingPausedBannerDismissed;
  if (parsed.data.reconnectBannerDismissed !== undefined)
    data.reconnectBannerDismissed = parsed.data.reconnectBannerDismissed;
  if (parsed.data.platformDegradedBannerDismissed !== undefined)
    data.platformDegradedBannerDismissed =
      parsed.data.platformDegradedBannerDismissed;
  if (parsed.data.tiktokBusinessBannerDismissed !== undefined)
    data.tiktokBusinessBannerDismissed =
      parsed.data.tiktokBusinessBannerDismissed;

  const user = await prisma.user.update({
    where: { id: userId! },
    data,
    select: {
      id: true,
      name: true,
      email: true,
      plan: true,
      creatorHeadline: true,
      creatorBio: true,
      emailOnPostSuccess: true,
      emailOnPostFailure: true,
      emailOnPostReminder: true,
      emailOnCreatorAlerts: true,
      emailOnPerformance: true,
      autoLoadTrendingFormats: true,
      hideDashboardRoadmap: true,
      hideDashboardTodos: true,
      autoEditingEnabled: true,
      joinDiscordDismissed: true,
      postingPausedBannerDismissed: true,
      reconnectBannerDismissed: true,
      platformDegradedBannerDismissed: true,
      tiktokBusinessBannerDismissed: true,
    },
  });

  return NextResponse.json(user);
}

/**
 * GET /api/user/profile
 * Return current user's profile info.
 */
export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: {
      id: true,
      name: true,
      email: true,
      image: true,
      plan: true,
      role: true,
      // Needed by AppLayout's onboarding gate: staff must never be bounced into
      // a setup wizard. That gate keys on `adminRole` ALONE — `plan: "ADMIN"`
      // is the comp/override sentinel (a free unlimited account for a partner
      // or test user) and confers no staff identity, so it must NOT open the
      // gate. See the comment on the check itself in
      // components/layout/AppLayout.tsx.
      adminRole: true,
      creatorHeadline: true,
      creatorBio: true,
      onboardingCompleted: true,
      createdAt: true,
      emailOnPostSuccess: true,
      emailOnPostFailure: true,
      emailOnPostReminder: true,
      emailOnCreatorAlerts: true,
      emailOnPerformance: true,
      autoLoadTrendingFormats: true,
      hideDashboardRoadmap: true,
      hideDashboardTodos: true,
      autoEditingEnabled: true,
      joinDiscordDismissed: true,
      postingPausedBannerDismissed: true,
      reconnectBannerDismissed: true,
      platformDegradedBannerDismissed: true,
      tiktokBusinessBannerDismissed: true,
      _count: {
        select: {
          connectedAccounts: true,
          scheduledPosts: true,
          campaigns: true,
        },
      },
    },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  // SELF-ONLY "Use my marketplace bio" source: the caller's own listed-portfolio
  // headline/bio, resolved through the SAME public-safe gate as the roster
  // fallback. `null` when they have no listed profile (or are hidden). This is
  // the acting user reading their OWN marketplace about — never anyone else's.
  const marketplaceAbout =
    (await getMarketplaceAbout([userId!])).get(userId!) ?? null;

  // For external URLs (Google profile pic), use directly
  // For S3 paths, use the avatar API endpoint which generates signed URLs
  const result = {
    ...user,
    image: user.image
      ? user.image.startsWith("http") ? user.image : `/api/user/avatar?v=${Date.now()}`
      : null,
    marketplaceAbout,
  };

  return NextResponse.json(result);
}

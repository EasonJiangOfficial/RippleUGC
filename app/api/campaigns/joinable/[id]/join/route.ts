/**
 * POST /api/campaigns/joinable/[id]/join — commit an open-campaign join at
 * wizard FINISH (Resolution B; campaign overhaul Phase 2).
 *
 * This is the ONE write of the open-join flow. Entry only PREVIEWS the master
 * (GET /api/campaigns/joinable/[id], zero writes); this POST carries the
 * joiner's edited config and commits everything atomically —
 * lib/campaign/finish-join-campaign.ts runs a per-creator advisory lock,
 * re-validates the master + own-campaigns cap IN-TX, creates the replica
 * (partial-unique claim → P2002 mapped to idempotent "already joined"), and
 * upserts the BrandMembership in the same transaction. No invite code: the
 * master must be admin-flagged `isJoinable`.
 *
 * The join is deliberately NOT impersonation-aware — the joiner is the raw
 * SESSION user (requireSession), never resolveActingUserId.
 */
import { NextRequest, NextResponse } from "next/server";
import { countHashtags, MAX_HASHTAGS } from "@/lib/hashtags";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import {
  finishJoinOpenCampaign,
  type JoinEdits,
} from "@/lib/campaign/finish-join-campaign";
import {
  attachWizardConnectedAccounts,
  normalizeWizardAccountIds,
  normalizeWizardPlatforms,
} from "@/lib/campaign/attach-wizard-accounts";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  hasUniqueViewThresholds,
  DUPLICATE_VIEWS_MESSAGE,
  MAX_PAY_RATE,
  MAX_PAY_VIEWS,
} from "@/lib/pay-validation";

type Params = { params: Promise<{ id: string }> };

// The joiner's edited config. Mirrors the bounds PATCH /api/campaigns/[id]
// enforces so a standalone replica's edits are validated identically; a brand
// replica ignores everything except notes server-side (finish-join brand strip).
const viewBonusTierSchema = z.object({
  views: z.number().int().nonnegative().max(MAX_PAY_VIEWS),
  bonus: z.number().nonnegative().finite().max(MAX_PAY_RATE),
});
const cpmTierSchema = z.object({
  views: z.number().int().positive().max(MAX_PAY_VIEWS),
  ratePerUnit: z.number().nonnegative().finite().max(MAX_PAY_RATE),
});

const finishSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  description: z.string().max(500).nullable().optional(),
  defaultHashtags: z
    .string()
    .max(2200)
    .nullable()
    .optional()
    .refine(
      (val) =>
        val === null ||
        val === undefined ||
        countHashtags(val) <= MAX_HASHTAGS,
      { message: "Maximum 5 hashtags allowed" },
    ),
  dailyVideos: z.number().int().min(1).max(30).optional(),
  paymentPerVideo: z
    .number()
    .nonnegative()
    .finite()
    .max(MAX_PAY_RATE)
    .nullable()
    .optional(),
  basePayMinViews: z.number().int().nonnegative().max(MAX_PAY_VIEWS).optional(),
  viewBonuses: z
    .array(viewBonusTierSchema)
    .refine(hasUniqueViewThresholds, DUPLICATE_VIEWS_MESSAGE)
    .nullable()
    .optional(),
  viewBonusMode: z.enum(["REPLACE", "ADD"]).optional(),
  cpmRate: z
    .number()
    .nonnegative()
    .finite()
    .max(MAX_PAY_RATE)
    .nullable()
    .optional(),
  cpmViewUnit: z.number().int().positive().max(MAX_PAY_VIEWS).optional(),
  cpmCapViews: z
    .number()
    .int()
    .nonnegative()
    .max(MAX_PAY_VIEWS)
    .nullable()
    .optional(),
  cpmTiers: z
    .array(cpmTierSchema)
    .refine(hasUniqueViewThresholds, DUPLICATE_VIEWS_MESSAGE)
    .nullable()
    .optional(),
  cpmMode: z.enum(["ADD", "REPLACE"]).optional(),
  cpmMinViews: z
    .number()
    .int()
    .nonnegative()
    .max(MAX_PAY_VIEWS)
    .nullable()
    .optional(),
  tierEvaluationMode: z
    .enum(["PER_VIDEO", "COMBINED_BRACKETED", "COMBINED_FLAT"])
    .optional(),
  // Stack 2 counting rules + the retainer and one-time flat-rate lanes.
  // BOUNDS ARE A BYTE-FOR-BYTE MIRROR of patchSchema in PATCH
  // /api/campaigns/[id] — that route is the backstop this one has to agree
  // with, and it is also where the same creator edits these fields the moment
  // the join has finished. Accepted here ONLY so a NOT-sponsored joiner (a
  // standalone brandId-null master, or a COMMUNITY-org one — an OPEN campaign
  // with no brand behind it) can set their own numbers instead of being shown
  // a "Set by the campaign" chip nobody set. A brand-SPONSORED master still
  // discards every one of them server-side: buildReplicaData strips all edits
  // except `notes` there (lib/campaign/finish-join-campaign.ts), so a brand's
  // committed retainer / one-time flat rate cannot be touched from this route.
  viewAggregationMode: z.enum(["HIGHEST", "COMBINED"]).optional(),
  viewFreezeDays: z.number().int().min(1).max(365).nullable().optional(),
  retainerEnabled: z.boolean().optional(),
  retainerAmount: z
    .number()
    .min(0)
    .finite()
    .max(MAX_PAY_RATE)
    .nullable()
    .optional(),
  flatRateEnabled: z.boolean().optional(),
  flatRateAmount: z
    .number()
    .min(0)
    .finite()
    .max(MAX_PAY_RATE)
    .nullable()
    .optional(),
  notes: z.string().max(10_000).nullable().optional(),
  // Deal-level Facebook cross-post default (the creator's own cost). Kept on a
  // brand-sponsored master too, like notes: buildReplicaData puts it in `base`.
  boostedFacebookCrosspost: z.boolean().optional(),
});

async function postHandler(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  // Body is the joiner's edited wizard state. Distinguish two cases the old
  // `req.json().catch(() => ({}))` conflated (Codex R2 #5): a genuinely
  // ABSENT/empty body (brand replica with no edits, or a plain "accept the
  // defaults" finish) is valid and means "no edits" → {}; a NON-empty but
  // MALFORMED/truncated body is a client error and must 400 with ZERO side
  // effects, never commit an irreversible join with master defaults.
  const rawText = await req.text();
  let raw: unknown;
  if (rawText.trim() === "") {
    raw = {}; // absent/empty body → no edits
  } else {
    try {
      raw = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        { error: "Invalid request body." },
        { status: 400 },
      );
    }
  }
  const parsed = finishSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  // Platforms the joiner connected INLINE during the wizard (step 5). A hint
  // only — the attach helper re-derives the actual accounts server-side from
  // (sessionUser, platform), so a tampered value can at worst adopt one of the
  // CALLER'S OWN orphaned accounts. finishSchema strips this key from `edits`
  // (it is not a campaign field), so it never pollutes the commit.
  const connectedPlatforms = normalizeWizardPlatforms(
    (raw as { connectedPlatforms?: unknown })?.connectedPlatforms as
      | string[]
      | undefined,
  );
  // The accounts the joiner EXPLICITLY ticked on step 5 — "post this campaign
  // from these accounts of mine" (owner report 2026-08: the step listed every
  // account the creator owned, promised they were "Connected", and then let the
  // server guess which one to bind). Same trust model as the platform hint: an
  // id is a REQUEST, re-fetched under a `userId: creatorId` fence by the attach
  // helper, which still refuses to steal an account live on another campaign.
  // Also NOT a campaign field, so finishSchema strips it from `edits`.
  const connectedAccountIds = normalizeWizardAccountIds(
    (raw as { connectedAccountIds?: unknown })?.connectedAccountIds as
      | string[]
      | undefined,
  );

  const result = await finishJoinOpenCampaign({
    creatorId: userId!,
    masterCampaignId: id,
    edits: parsed.data as JoinEdits,
  });

  if (!result.ok) {
    // PLAN_CAP + NOT_CREATOR → 403 (only PLAN_CAP carries upgradeRequired, so the
    // wizard routes it to the capped/upgrade screen); NAME_CONFLICT → 409 with the
    // legacy connect-route error body (the wizard shows it inline as finishError,
    // no wizard reopen); PAY_INVALID → 400 (a bad RESULTING pay structure — the
    // same class the other pay writers reject at the edit boundary, Codex R2 #4);
    // MASTER_NOT_FOUND + OWN_CAMPAIGN → 404. Self-join is allowed for STANDALONE
    // masters, but a BRANDED master the caller OWNS is rejected with OWN_CAMPAIGN
    // (owner 2026-07-17, narrowed after Codex R2 #1) — its replica would be an
    // unusable org-root-shaped campaign. Matches the wizard's entry/finish phase
    // machine.
    let status: number;
    if (result.code === "PLAN_CAP" || result.code === "NOT_CREATOR") {
      status = 403;
    } else if (result.code === "NAME_CONFLICT") {
      status = 409;
    } else if (result.code === "PAY_INVALID") {
      status = 400;
    } else {
      // MASTER_NOT_FOUND + OWN_CAMPAIGN both surface as 404.
      status = 404;
    }
    return NextResponse.json(
      {
        error: result.message,
        ...(result.code === "PLAN_CAP" ? { upgradeRequired: true } : {}),
      },
      { status },
    );
  }

  // AUTO-ATTACH AT FINISH: attach the accounts the joiner connected inline
  // during the wizard to the just-created replica, reusing the shared
  // decideCampaignAttach safety line. Server-verified ownership (campaign +
  // accounts both scoped to this creator), never mutates the master, and an
  // account bound to a DIFFERENT campaign is REPORTED (boundElsewhere), never
  // stolen. Deliberately does NOT block the join: an attach failure must not
  // fail an already-committed join, so it is best-effort and swallowed.
  let boundElsewhere: Awaited<
    ReturnType<typeof attachWizardConnectedAccounts>
  >["boundElsewhere"] = [];
  if (connectedPlatforms.length > 0 || connectedAccountIds.length > 0) {
    try {
      const attachResult = await attachWizardConnectedAccounts({
        creatorId: userId!,
        campaignId: result.campaign.id,
        platforms: connectedPlatforms,
        accountIds: connectedAccountIds,
      });
      boundElsewhere = attachResult.boundElsewhere;
    } catch (err) {
      console.error("[join] finish-time account attach failed:", err);
    }
  }

  // created → 201 (new replica); already-joined + linked → 200 (an existing row
  // is now attached to this master — the wizard opens the campaign either way).
  // `boundElsewhere` (if any) is carried to the campaign page via the shared
  // be_* query channel so the "already connected to <campaign>" card surfaces.
  return NextResponse.json(
    {
      message: `Joined "${result.campaign.name}"`,
      campaignId: result.campaign.id,
      boundElsewhere,
    },
    { status: result.status === "created" ? 201 : 200 },
  );
}

export const POST = routeHandler(
  "campaigns/joinable/[id]/join POST",
  postHandler,
);

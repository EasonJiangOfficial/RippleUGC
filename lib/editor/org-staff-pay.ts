/**
 * Org-editor pay — Ripple does NOT mint EditorEarning; the editor tracks
 * finished videos per creator and sets what the organization owes.
 *
 * Owner, 2026-09-18: editors on an organization do not get credits, but their
 * vids are still tracked per creator so they can calculate how much they made.
 * They set organization charging (credits and USD) on the editor side.
 *
 * Skip Ripple mint when THIS job's brand is a non-platform org AND the editor
 * holds an EDITOR/HEAD_EDITOR seat there AND (they have an assignment on that
 * org OR they have turned org charging on). Brand-scoped marketplace
 * contractors with a seat but no assignment and no rates still get Ripple pay.
 *
 * All seat/assignment/rate reads for the skip run INSIDE the claim
 * transaction (METHOD: do not read the rule outside the write).
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isPlatformOrgId } from "@/lib/platform-org";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";
import { CREDIT_CENTS, formatCredits } from "@/lib/credits/cash-value";
import { orgDisplayName } from "@/lib/editor/outside-work";
import { derivePostTitle } from "@/lib/planner/post-title";

export const ORG_CHARGE_MAX_CENTS_PER_VIDEO = 1_000_000;

const ORG_CHARGE_AMOUNT_PATTERN = /^(\d{1,9})(?:\.(\d{1,2}))?$/;

/**
 * Parse a credits-or-USD rate the editor typed. Same shape as a withdrawal
 * amount: digits, at most two decimals, integer cents. Never a float.
 */
export function parseOrgChargeAmount(
  raw: unknown,
  unit: "credits" | "usd",
): { readonly ok: true; readonly cents: number } | { readonly ok: false; readonly error: string } {
  const example = unit === "credits" ? "5.00" : "40.00";
  const noun = unit === "credits" ? "credits" : "USD";
  if (typeof raw !== "string") {
    return {
      ok: false,
      error: `Enter the ${noun} per video (for example ${example}).`,
    };
  }
  const trimmed = raw.trim();
  const match = ORG_CHARGE_AMOUNT_PATTERN.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      error:
        `"${trimmed.slice(0, 32)}" is not a ${noun} amount we can store. Use digits with ` +
        `at most two decimal places, like ${example}.`,
    };
  }
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? "0").padEnd(2, "0"));
  const cents = whole * CREDIT_CENTS + fraction;
  if (cents > ORG_CHARGE_MAX_CENTS_PER_VIDEO) {
    return { ok: false, error: `${noun} per video is out of range.` };
  }
  return { ok: true, cents };
}


export interface OrgChargeSkipFacts {
  readonly brandId: string | null;
  readonly isPlatformOrg: boolean;
  readonly hasEditorSeat: boolean;
  readonly hasAssignment: boolean;
  readonly chargingEnabled: boolean;
}

/** Pure. True = do not mint EditorEarning for this job. */
export function shouldSkipRipplePayForOrgJob(facts: OrgChargeSkipFacts): boolean {
  if (!facts.brandId) return false;
  if (facts.isPlatformOrg) return false;
  if (!facts.hasEditorSeat) return false;
  return facts.hasAssignment || facts.chargingEnabled;
}

export function orgChargingEnabled(
  creditsPerVideoCents: number,
  usdCentsPerVideo: number,
): boolean {
  return creditsPerVideoCents > 0 || usdCentsPerVideo > 0;
}

export function orgChargeProduct(videoCount: number, centsPerVideo: number): number {
  if (!Number.isSafeInteger(videoCount) || videoCount < 0) {
    throw new Error("orgChargeProduct: videoCount must be a non-negative integer");
  }
  if (!Number.isSafeInteger(centsPerVideo) || centsPerVideo < 0) {
    throw new Error("orgChargeProduct: centsPerVideo must be a non-negative integer");
  }
  const product = videoCount * centsPerVideo;
  if (!Number.isSafeInteger(product)) {
    throw new Error("orgChargeProduct: product is not a safe integer");
  }
  return product;
}

/** Pure. A missing override uses the default. An override of 0 is a real rate. */
export function resolveOrgChargeVideoRate(input: {
  defaultCreditsCents: number;
  defaultUsdCents: number;
  override: { creditsPerVideoCents: number; usdCentsPerVideo: number } | null;
}): { creditsCents: number; usdCents: number; usesDefault: boolean } {
  if (!input.override) {
    return {
      creditsCents: input.defaultCreditsCents,
      usdCents: input.defaultUsdCents,
      usesDefault: true,
    };
  }
  return {
    creditsCents: input.override.creditsPerVideoCents,
    usdCents: input.override.usdCentsPerVideo,
    usesDefault: false,
  };
}

type Tx = Prisma.TransactionClient;

export async function isOrgStaffRipplePaySkippedInTx(
  tx: Tx,
  editorUserId: string,
  brandId: string | null,
): Promise<boolean> {
  if (!brandId) return false;
  const isPlatformOrg = await isPlatformOrgId(tx, brandId);
  const seat = await tx.brandTeamMember.findFirst({
    where: {
      userId: editorUserId,
      brandId,
      role: { in: [...EDITOR_STAFF_ROLES] },
    },
    select: { id: true },
  });
  const assignment = seat
    ? await tx.editorAssignment.findFirst({
        where: { editorUserId, brandId },
        select: { id: true },
      })
    : null;
  const settings = seat
    ? await tx.editorOrgChargeSettings.findUnique({
        where: { editorUserId_brandId: { editorUserId, brandId } },
        select: { creditsPerVideoCents: true, usdCentsPerVideo: true },
      })
    : null;
  return shouldSkipRipplePayForOrgJob({
    brandId,
    isPlatformOrg,
    hasEditorSeat: !!seat,
    hasAssignment: !!assignment,
    chargingEnabled: settings
      ? orgChargingEnabled(settings.creditsPerVideoCents, settings.usdCentsPerVideo)
      : false,
  });
}

export interface OrgEditorVideoRow {
  scheduledPostId: string;
  title: string;
  scheduledAt: string | null;
  creditsCents: number;
  usdCents: number;
  creditsLabel: string;
  usdLabel: string;
  usesDefault: boolean;
}

export interface OrgEditorCreatorRow {
  creatorUserId: string;
  creatorName: string;
  videosEdited: number;
  creditsCents: number;
  usdCents: number;
  creditsLabel: string;
  usdLabel: string;
  videos: OrgEditorVideoRow[];
}

export interface OrgEditorChargeOrgRow {
  brandId: string;
  orgName: string;
  creditsPerVideoCents: number;
  usdCentsPerVideo: number;
  creditsPerVideoLabel: string;
  usdPerVideoLabel: string;
  creators: OrgEditorCreatorRow[];
  totals: {
    videosEdited: number;
    creditsCents: number;
    usdCents: number;
    creditsLabel: string;
    usdLabel: string;
  };
}

function usdLabel(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const fraction = abs % 100;
  const whole = (abs - fraction) / 100;
  return `${negative ? "-" : ""}${whole}.${String(fraction).padStart(2, "0")}`;
}

export async function listEditorOrgChargeOrgs(
  editorUserId: string,
  client: Tx | typeof prisma = prisma,
): Promise<OrgEditorChargeOrgRow[]> {
  const seats = await client.brandTeamMember.findMany({
    where: {
      userId: editorUserId,
      role: { in: [...EDITOR_STAFF_ROLES] },
    },
    select: { brandId: true },
  });
  if (seats.length === 0) return [];

  const brandIds = [...new Set(seats.map((s) => s.brandId))];
  const orgs = await client.user.findMany({
    where: { id: { in: brandIds }, isPlatformOrg: false },
    select: { id: true, name: true, brandName: true },
  });
  if (orgs.length === 0) return [];
  const orgIds = orgs.map((o) => o.id);

  const [settings, assignments, donePosts, videoRates] = await Promise.all([
    client.editorOrgChargeSettings.findMany({
      where: { editorUserId, brandId: { in: orgIds } },
    }),
    client.editorAssignment.findMany({
      where: { editorUserId, brandId: { in: orgIds } },
      select: { brandId: true, creatorUserId: true },
    }),
    client.scheduledPost.findMany({
      where: {
        editedByUserId: editorUserId,
        editorState: "DONE",
      },
      select: {
        id: true,
        userId: true,
        description: true,
        scheduledAt: true,
        editedByUserId: true,
        editorState: true,
      },
    }),
    client.editorOrgChargeVideoRate.findMany({
      where: { editorUserId },
      select: {
        scheduledPostId: true,
        creditsPerVideoCents: true,
        usdCentsPerVideo: true,
      },
    }),
  ]);

  const settingsByOrg = new Map(settings.map((s) => [s.brandId, s] as const));
  const overrideByPost = new Map(
    videoRates.map((r) => [r.scheduledPostId, r] as const),
  );
  const creatorsByOrg = new Map<string, Set<string>>();
  for (const a of assignments) {
    const set = creatorsByOrg.get(a.brandId) ?? new Set<string>();
    set.add(a.creatorUserId);
    creatorsByOrg.set(a.brandId, set);
  }

  const assignmentOrgByCreator = new Map<string, string>();
  for (const a of assignments) {
    assignmentOrgByCreator.set(a.creatorUserId, a.brandId);
  }

  const videosByCreator = new Map<string, typeof donePosts>();
  for (const post of donePosts) {
    const orgId = assignmentOrgByCreator.get(post.userId);
    if (!orgId || !orgIds.includes(orgId)) continue;
    const list = videosByCreator.get(post.userId) ?? [];
    list.push(post);
    videosByCreator.set(post.userId, list);
    const set = creatorsByOrg.get(orgId) ?? new Set<string>();
    set.add(post.userId);
    creatorsByOrg.set(orgId, set);
  }

  const creatorIds = [
    ...new Set([...assignmentOrgByCreator.keys(), ...videosByCreator.keys()]),
  ];
  const creatorRows = creatorIds.length
    ? await client.user.findMany({
        where: { id: { in: creatorIds } },
        select: { id: true, name: true },
      })
    : [];
  const creatorName = new Map(
    creatorRows.map((u) => [u.id, u.name || "Creator"] as const),
  );

  return orgs.map((org) => {
    const rate = settingsByOrg.get(org.id);
    const creditsPerVideoCents = rate?.creditsPerVideoCents ?? 0;
    const usdCentsPerVideo = rate?.usdCentsPerVideo ?? 0;
    const creatorSet = creatorsByOrg.get(org.id) ?? new Set<string>();
    const creators: OrgEditorCreatorRow[] = [...creatorSet]
      .sort((a, b) =>
        (creatorName.get(a) ?? a).localeCompare(creatorName.get(b) ?? b),
      )
      .map((creatorUserId) => {
        const posts = [...(videosByCreator.get(creatorUserId) ?? [])].sort(
          (a, b) => {
            const at = a.scheduledAt ? new Date(a.scheduledAt).getTime() : 0;
            const bt = b.scheduledAt ? new Date(b.scheduledAt).getTime() : 0;
            return at - bt;
          },
        );
        const videos: OrgEditorVideoRow[] = posts.map((post) => {
          const resolved = resolveOrgChargeVideoRate({
            defaultCreditsCents: creditsPerVideoCents,
            defaultUsdCents: usdCentsPerVideo,
            override: overrideByPost.get(post.id) ?? null,
          });
          return {
            scheduledPostId: post.id,
            title: derivePostTitle({ description: post.description }),
            scheduledAt: post.scheduledAt
              ? new Date(post.scheduledAt).toISOString()
              : null,
            creditsCents: resolved.creditsCents,
            usdCents: resolved.usdCents,
            creditsLabel: formatCredits(resolved.creditsCents),
            usdLabel: usdLabel(resolved.usdCents),
            usesDefault: resolved.usesDefault,
          };
        });
        const creditsCents = videos.reduce((n, v) => n + v.creditsCents, 0);
        const usdCents = videos.reduce((n, v) => n + v.usdCents, 0);
        return {
          creatorUserId,
          creatorName: creatorName.get(creatorUserId) ?? "Creator",
          videosEdited: videos.length,
          creditsCents,
          usdCents,
          creditsLabel: formatCredits(creditsCents),
          usdLabel: usdLabel(usdCents),
          videos,
        };
      });
    const totalsVideos = creators.reduce((n, c) => n + c.videosEdited, 0);
    const totalsCredits = creators.reduce((n, c) => n + c.creditsCents, 0);
    const totalsUsd = creators.reduce((n, c) => n + c.usdCents, 0);
    return {
      brandId: org.id,
      orgName: orgDisplayName(org),
      creditsPerVideoCents,
      usdCentsPerVideo,
      creditsPerVideoLabel: formatCredits(creditsPerVideoCents),
      usdPerVideoLabel: usdLabel(usdCentsPerVideo),
      creators,
      totals: {
        videosEdited: totalsVideos,
        creditsCents: totalsCredits,
        usdCents: totalsUsd,
        creditsLabel: formatCredits(totalsCredits),
        usdLabel: usdLabel(totalsUsd),
      },
    };
  });
}

export async function saveEditorOrgChargeRates(
  input: {
    editorUserId: string;
    brandId: string;
    creditsPerVideoCents: number;
    usdCentsPerVideo: number;
  },
  client: Tx | typeof prisma = prisma,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (
    !Number.isSafeInteger(input.creditsPerVideoCents) ||
    input.creditsPerVideoCents < 0 ||
    input.creditsPerVideoCents > ORG_CHARGE_MAX_CENTS_PER_VIDEO
  ) {
    return { ok: false, status: 400, error: "Credits per video is out of range." };
  }
  if (
    !Number.isSafeInteger(input.usdCentsPerVideo) ||
    input.usdCentsPerVideo < 0 ||
    input.usdCentsPerVideo > ORG_CHARGE_MAX_CENTS_PER_VIDEO
  ) {
    return { ok: false, status: 400, error: "USD per video is out of range." };
  }

  const seat = await client.brandTeamMember.findFirst({
    where: {
      userId: input.editorUserId,
      brandId: input.brandId,
      role: { in: [...EDITOR_STAFF_ROLES] },
    },
    select: { id: true },
  });
  if (!seat) {
    return { ok: false, status: 403, error: "You do not hold an editor seat on that organization." };
  }
  if (await isPlatformOrgId(client, input.brandId)) {
    return { ok: false, status: 400, error: "Ripple pool work still uses Ripple pay, not org charging." };
  }

  await client.editorOrgChargeSettings.upsert({
    where: {
      editorUserId_brandId: {
        editorUserId: input.editorUserId,
        brandId: input.brandId,
      },
    },
    create: {
      editorUserId: input.editorUserId,
      brandId: input.brandId,
      creditsPerVideoCents: input.creditsPerVideoCents,
      usdCentsPerVideo: input.usdCentsPerVideo,
    },
    update: {
      creditsPerVideoCents: input.creditsPerVideoCents,
      usdCentsPerVideo: input.usdCentsPerVideo,
    },
  });
  return { ok: true };
}

export async function saveEditorOrgChargeVideoRate(
  input: {
    editorUserId: string;
    scheduledPostId: string;
    clear?: boolean;
    creditsPerVideoCents?: number;
    usdCentsPerVideo?: number;
  },
  client: Tx | typeof prisma = prisma,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const post = await client.scheduledPost.findUnique({
    where: { id: input.scheduledPostId },
    select: {
      id: true,
      userId: true,
      editedByUserId: true,
      editorState: true,
    },
  });
  if (!post) {
    return { ok: false, status: 404, error: "Video not found." };
  }
  if (post.editedByUserId !== input.editorUserId || post.editorState !== "DONE") {
    return { ok: false, status: 403, error: "You can only set a rate on a video you finished." };
  }

  const assignment = await client.editorAssignment.findFirst({
    where: { editorUserId: input.editorUserId, creatorUserId: post.userId },
    select: { brandId: true },
  });
  if (!assignment) {
    return { ok: false, status: 403, error: "That video is not on an organization you edit for." };
  }

  const seat = await client.brandTeamMember.findFirst({
    where: {
      userId: input.editorUserId,
      brandId: assignment.brandId,
      role: { in: [...EDITOR_STAFF_ROLES] },
    },
    select: { id: true },
  });
  if (!seat) {
    return { ok: false, status: 403, error: "You do not hold an editor seat on that organization." };
  }
  if (await isPlatformOrgId(client, assignment.brandId)) {
    return { ok: false, status: 400, error: "Ripple pool work still uses Ripple pay, not org charging." };
  }

  if (input.clear) {
    await client.editorOrgChargeVideoRate.deleteMany({
      where: {
        editorUserId: input.editorUserId,
        scheduledPostId: input.scheduledPostId,
      },
    });
    return { ok: true };
  }

  const credits = input.creditsPerVideoCents;
  const usd = input.usdCentsPerVideo;
  if (
    !Number.isSafeInteger(credits) ||
    (credits ?? 0) < 0 ||
    (credits ?? 0) > ORG_CHARGE_MAX_CENTS_PER_VIDEO
  ) {
    return { ok: false, status: 400, error: "Credits per video is out of range." };
  }
  if (
    !Number.isSafeInteger(usd) ||
    (usd ?? 0) < 0 ||
    (usd ?? 0) > ORG_CHARGE_MAX_CENTS_PER_VIDEO
  ) {
    return { ok: false, status: 400, error: "USD per video is out of range." };
  }

  await client.editorOrgChargeVideoRate.upsert({
    where: {
      editorUserId_scheduledPostId: {
        editorUserId: input.editorUserId,
        scheduledPostId: input.scheduledPostId,
      },
    },
    create: {
      editorUserId: input.editorUserId,
      scheduledPostId: input.scheduledPostId,
      creditsPerVideoCents: credits as number,
      usdCentsPerVideo: usd as number,
    },
    update: {
      creditsPerVideoCents: credits as number,
      usdCentsPerVideo: usd as number,
    },
  });
  return { ok: true };
}

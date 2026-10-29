/**
 * A community coach edits one of a member's UGC deals
 * (PATCH /api/org/members/[creatorId]/deals/[campaignId]?orgKind=community).
 *
 * Owner, 2026-10-28: "Allow me to add a targeted amount of posts for their
 * campaigns. Allow me to change details about their campaign from my side
 * since they're in my community."
 *
 * WHAT A COACH MAY EDIT: `name`, `description` and posts per day
 * (`dailyVideos`, 1-30, the creator's own range on PATCH /api/campaigns/[id]).
 * Nothing else: the schema is `.strict()`, so a pay key is a 400, never a
 * silently dropped field.
 *
 * WHICH DEALS ({@link coachEditableDealWhere}): the target calendar's deal set
 * (`orgDealSetWhere`, lib/org/daily-target-calendar.ts), narrowed to live rows
 * with `brandId = null`, community lens only. That is the creator's personal
 * deals and their replicas of standalone masters, exactly what the creator
 * edits themself. Refused (404, before any write):
 *  - brand-sponsored deals: the brand owns those fields;
 *  - a community's own program rows (owner 2026-08-20: never a UGC deal on any
 *    lens; the program save overwrites them anyway);
 *  - brand-linked legacy replicas: the admin master save matches them by
 *    `{masterCampaignId: null, name}`, so a rename would unlink them;
 *  - archived rows, masters, the org-root row, another creator's ids.
 *
 * THE WRITE is one compare-and-set: `updateMany` on (id, the editable set
 * again, this org's membership, `updatedAt = expected`). Two coaches saving
 * the same version: one wins, the other gets 0 rows and a 409. A row that was
 * archived, linked to a brand, or a member removed from the roster between the
 * read and the write also matches 0 rows. A rename onto another live deal's
 * name hits the partial unique index (userId, name) and is a 409, not a 500.
 *
 * AFTER THE WRITE, best-effort, never failing the save: the Drive auto-post
 * times follow a new posts-per-day (as the creator's own PATCH does). The edit
 * is SILENT: owner, 2026-10-29, asked whether the creator should be told,
 * chose "Silent" — no bell, email or Discord. A crash after the write loses
 * only the Drive sync; the save itself stands. Later, an admin standalone-master save
 * still copies `dailyVideos` onto these replicas: last write wins, as today.
 *
 * MONEY-FREE AND EMAIL-FREE: every select names its columns; the response and
 * the detail payload's `dealTerms` carry id, name, description, posts per day
 * and the version only.
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { OrgKind } from "@/lib/brand-auth";
import { orgDealSetWhere } from "@/lib/org/daily-target-calendar";
import { syncDriveCustomTimesForCampaigns } from "@/lib/drive/custom-times";

/**
 * One field a coach changed on a creator's UGC deal. Named in the edit log
 * line only: the owner chose "Silent" (2026-10-29), so no notification of any
 * kind reaches the creator.
 */
export type CampaignEditChange =
  | { field: "name"; from: string; to: string }
  | { field: "description" }
  | { field: "dailyVideos"; from: number; to: number };

export const DEAL_NAME_TAKEN_MESSAGE = "A UGC deal with this name already exists";
export const DEAL_CHANGED_MESSAGE = "This UGC deal changed since you opened it.";

export const DEAL_NAME_MAX = 80;
export const DEAL_DESCRIPTION_MAX = 500;
export const DEAL_DAILY_MIN = 1;
export const DEAL_DAILY_MAX = 30;

type DealGate = { orgId: string; orgKind: OrgKind };

/** The deal terms a coach sees and edits. Named columns, never `*`. */
export const DEAL_TERMS_SELECT = {
  id: true,
  name: true,
  description: true,
  dailyVideos: true,
  updatedAt: true,
} satisfies Prisma.CampaignSelect;

type DealTermsRow = Prisma.CampaignGetPayload<{ select: typeof DEAL_TERMS_SELECT }>;

/** The wire shape (the PATCH response and the detail payload's `dealTerms`). */
export interface DealTerms {
  id: string;
  name: string;
  description: string | null;
  dailyVideos: number;
  /** ISO; sent back as `expectedUpdatedAt`. */
  updatedAt: string;
}

export function toDealTerms(row: DealTermsRow): DealTerms {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    dailyVideos: row.dailyVideos,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * The deals a coach may edit (module doc). Only a COMMUNITY gate edits; any
 * other kind matches nothing, so a caller that forgets the route's 403 still
 * cannot reach a row.
 */
export function coachEditableDealWhere(gate: DealGate, creatorId: string): Prisma.CampaignWhereInput {
  if (gate.orgKind !== "COMMUNITY") return { id: { in: [] } };
  return { ...orgDealSetWhere(gate, creatorId), archivedAt: null, brandId: null };
}

/** Every deal of this member the coach may edit, by name. */
export async function coachEditableDeals(gate: DealGate, creatorId: string): Promise<DealTerms[]> {
  if (gate.orgKind !== "COMMUNITY") return [];
  const rows = await prisma.campaign.findMany({
    where: coachEditableDealWhere(gate, creatorId),
    select: DEAL_TERMS_SELECT,
    orderBy: { name: "asc" },
  });
  return rows.map(toDealTerms);
}

/** One editable deal, or null (the route's 404). */
export async function findCoachEditableDeal(
  gate: DealGate,
  creatorId: string,
  campaignId: string,
): Promise<DealTermsRow | null> {
  return prisma.campaign.findFirst({
    where: { ...coachEditableDealWhere(gate, creatorId), id: campaignId },
    select: DEAL_TERMS_SELECT,
  });
}

const editSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(DEAL_NAME_MAX).optional(),
    description: z
      .string()
      .trim()
      .max(DEAL_DESCRIPTION_MAX)
      .nullable()
      .optional()
      .transform((v) => (v === "" ? null : v)),
    dailyVideos: z.number().int().min(DEAL_DAILY_MIN).max(DEAL_DAILY_MAX).optional(),
    expectedUpdatedAt: z.string().datetime(),
  })
  .strict()
  .refine(
    (v) => v.name !== undefined || v.description !== undefined || v.dailyVideos !== undefined,
    "Nothing to change",
  );

export type MemberDealEditInput = z.infer<typeof editSchema>;

export function parseMemberDealEdit(
  body: unknown,
): { input: MemberDealEditInput; error: null } | { input: null; error: string } {
  const parsed = editSchema.safeParse(body);
  if (parsed.success) return { input: parsed.data, error: null };
  const issue = parsed.error.issues[0];
  if (issue?.code === "unrecognized_keys") {
    return { input: null, error: `Unknown field: ${issue.keys.join(", ")}` };
  }
  const path = issue?.path.join(".");
  return { input: null, error: path ? `${path}: ${issue.message}` : (issue?.message ?? "Invalid body") };
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002";
}

export type MemberDealEditResult =
  | { kind: "ok"; deal: DealTerms }
  | { kind: "conflict"; message: string };

/**
 * The compare-and-set write, then the Drive sync (module doc). Silent: no notification.
 * `deal` is the row {@link findCoachEditableDeal} returned for this gate.
 */
export async function applyMemberDealEdit(args: {
  gate: DealGate & { orgName: string; userId: string };
  creatorId: string;
  deal: DealTermsRow;
  input: MemberDealEditInput;
  now?: Date;
}): Promise<MemberDealEditResult> {
  const { gate, creatorId, deal, input } = args;
  if (new Date(input.expectedUpdatedAt).getTime() !== deal.updatedAt.getTime()) {
    return { kind: "conflict", message: DEAL_CHANGED_MESSAGE };
  }

  const next = {
    name: input.name ?? deal.name,
    description: input.description !== undefined ? input.description : deal.description,
    dailyVideos: input.dailyVideos ?? deal.dailyVideos,
  };
  const changes: CampaignEditChange[] = [];
  const data: { name?: string; description?: string | null; dailyVideos?: number } = {};
  if (next.name !== deal.name) {
    changes.push({ field: "name", from: deal.name, to: next.name });
    data.name = next.name;
  }
  if (next.description !== deal.description) {
    changes.push({ field: "description" });
    data.description = next.description;
  }
  if (next.dailyVideos !== deal.dailyVideos) {
    changes.push({ field: "dailyVideos", from: deal.dailyVideos, to: next.dailyVideos });
    data.dailyVideos = next.dailyVideos;
  }
  if (changes.length === 0) return { kind: "ok", deal: toDealTerms(deal) };

  const updatedAt = args.now ?? new Date();
  try {
    const written = await prisma.campaign.updateMany({
      where: {
        ...coachEditableDealWhere(gate, creatorId),
        id: deal.id,
        updatedAt: deal.updatedAt,
        user: { creatorMemberships: { some: { brandId: gate.orgId } } },
      },
      data: { ...data, updatedAt },
    });
    if (written.count === 0) return { kind: "conflict", message: DEAL_CHANGED_MESSAGE };
  } catch (err) {
    if (isUniqueViolation(err)) return { kind: "conflict", message: DEAL_NAME_TAKEN_MESSAGE };
    throw err;
  }

  if (data.dailyVideos !== undefined) {
    try {
      await syncDriveCustomTimesForCampaigns([deal.id], data.dailyVideos);
    } catch (err) {
      console.error(
        "[member-deal-edit] drive customTimes sync failed:",
        err instanceof Error ? err.message : err,
      );
    }
  }
  // Silent by owner ruling (2026-10-29: "Silent"): no bell, email or Discord.
  console.info(
    `[member-deal-edit] org=${gate.orgId} actor=${gate.userId} creator=${creatorId} deal=${deal.id} ` +
      `fields=${changes.map((c) => c.field).join(",")}`,
  );

  return {
    kind: "ok",
    deal: toDealTerms({ id: deal.id, ...next, updatedAt }),
  };
}

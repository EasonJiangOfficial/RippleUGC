/**
 * A community coach runs a student's UGC deals: create, edit, archive and
 * restore (routes under /api/org/members/[creatorId]/deals, ?orgKind=community).
 *
 * Owner, 2026-10-28: "Allow me to add a targeted amount of posts for their
 * campaigns." Owner, 2026-11-03: "I want to be able to change whatever for
 * them, add deals, change info about deals".
 *
 * WHAT A COACH MAY EDIT: every field the student edits on PATCH
 * /api/campaigns/[id] (`DEAL_EDITABLE_FIELDS`, lib/campaigns/deal-fields.ts):
 * name, description, color, hashtags, posts per day and every pay field. The
 * body is `.strict()`: any other key is a 400, never a silently dropped field.
 * Owner override of the money-free coach lens (2026-11-03): THIS editor shows
 * and writes pay. Every other coach surface stays money-free.
 *
 * WHICH DEALS ({@link coachEditableDealWhere}): the student's own deal rows
 * with `brandId = null` that are not masters. That is their personal deals and
 * their replicas of standalone masters, exactly what they edit themself. No
 * account needs to be on the deal: a deal the coach just made may have none.
 * Refused (404, before any write): brand-sponsored deals, a community's own
 * program rows (brandId set), masters, another creator's ids. Archived rows are
 * listed separately ({@link coachArchivedDeals}) for restore only.
 *
 * ONE WRITE PATH: create and edit go through lib/campaigns/deal-write.ts, the
 * same functions the student's own POST and PATCH run, so the two doors can
 * never accept different values (a create's pay is written by the edit
 * function, right after the create). A coach edit is compare-and-set on
 * `expectedUpdatedAt`; the student's own edit stays last-write-wins. The plan
 * cap is the STUDENT's, checked under the student's deal-cap lock.
 *
 * SILENT (owner, 2026-10-29: "Silent"): no bell, email or Discord. One
 * console.info line names the org, the real actor, the student, the deal and
 * the fields, never their values.
 *
 * SEVERAL COMMUNITIES (D16). Nothing stops a student joining a second
 * community: BrandMembership is unique only on (brandId, creatorId), and every
 * join path (invite accept, join-campaign, finish-join-campaign) upserts the
 * membership with no "already in a community" check. A student's personal
 * deals belong to no community, so the deal set above has no community key:
 * any coach of ANY community the student is on may act on all of them
 * (today's semantics, by decision). The only per-community scope is the roster
 * check ({@link onRoster}): the acting org must have the student right now.
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { OrgKind } from "@/lib/brand-auth";
import {
  DEAL_EDITABLE_FIELDS,
  dealCreateSchema,
  dealPatchSchema,
  type DealEditableField,
  type DealEditableValues,
} from "@/lib/campaigns/deal-fields";
// ⚠️ deal-write imports DEAL_CHANGED_MESSAGE from this module: a cycle. It is
// safe only while NEITHER module reads the other's values at load time, so
// every deal-write value below is used inside a function, never at top level.
import {
  acquireDealCapLock,
  applyCreatorDealPatch,
  createCreatorDeal,
  toDealEditableValues,
  type DealFieldErrors,
} from "@/lib/campaigns/deal-write";
import { FLAT_DECREASING_RATE_MESSAGE, violatesFlatMonotonicRates } from "@/lib/pay-validation";
import { archiveCampaign, restoreCampaign } from "@/lib/campaign-archive";
import { countsTowardDealCap } from "@/lib/campaign/deal-cap-scope";
import { dealCapStatus } from "@/lib/plan";
import { resolveCreatorDisplayName } from "@/lib/campaigns/creator-display-name";
import { coachDealCapSentence } from "@/lib/org/coach-deal-copy";

export const DEAL_NAME_TAKEN_MESSAGE = "A UGC deal with this name already exists";
export const DEAL_CHANGED_MESSAGE = "This UGC deal changed since you opened it.";

/**
 * Per coach (the real signed-in person), for deal creates and account adds.
 * Fails CLOSED: an account add runs a paid public-read probe and joins the
 * paid hourly feed tick, so a Redis outage must not lift the cap.
 */
export const COACH_WRITE_RATE_LIMIT = { maxRequests: 30, windowSec: 3600, failClosed: true } as const;

export type DealGate = { orgId: string; orgKind: OrgKind };
type ActorGate = DealGate & { userId: string };

const EDITABLE_TRUE = Object.fromEntries(DEAL_EDITABLE_FIELDS.map((f) => [f, true])) as {
  [K in DealEditableField]: true;
};

/** The editable columns plus id and version. Named columns, never `*`. */
export const COACH_DEAL_SELECT = { id: true, updatedAt: true, ...EDITABLE_TRUE };

export type CoachDealRow = Prisma.CampaignGetPayload<{ select: typeof COACH_DEAL_SELECT }>;

/**
 * The fields every deal editor reads: id, version, name, description, posts
 * per day. {@link CoachDealTerms} is a superset, so a client typed on this
 * keeps working against the full payload.
 */
export interface DealTerms {
  id: string;
  name: string;
  description: string | null;
  dailyVideos: number;
  /** ISO; sent back as `expectedUpdatedAt`. */
  updatedAt: string;
}

/** The wire shape: the detail payload's `dealTerms` and every write's `deal`. */
export type CoachDealTerms = DealTerms & DealEditableValues;

export interface ArchivedDeal {
  id: string;
  name: string;
  archivedAt: string;
}

export function toDealTerms(row: CoachDealRow): CoachDealTerms {
  return { id: row.id, updatedAt: row.updatedAt.toISOString(), ...toDealEditableValues(row) };
}

/**
 * Matches no row. Keyed on `userId`, never `id`: every caller spreads this and
 * then sets `id`, and an `id`-keyed empty set would be overwritten into "this
 * deal, whoever owns it".
 */
const NOTHING: Prisma.CampaignWhereInput = { userId: { in: [] } };

/**
 * The deals a coach may edit (module doc). Only a COMMUNITY gate edits; any
 * other kind matches nothing, so a caller that forgets the route's 403 still
 * cannot reach a row.
 */
export function coachEditableDealWhere(gate: DealGate, creatorId: string): Prisma.CampaignWhereInput {
  if (gate.orgKind !== "COMMUNITY") return NOTHING;
  return { userId: creatorId, isMaster: false, brandId: null, archivedAt: null };
}

/** The same deals once archived: listed for restore, never edited. */
export function coachArchivedDealWhere(gate: DealGate, creatorId: string): Prisma.CampaignWhereInput {
  if (gate.orgKind !== "COMMUNITY") return NOTHING;
  return { userId: creatorId, isMaster: false, brandId: null, archivedAt: { not: null } };
}

/** The student is still on this org's roster (as a User where). */
export function rosterUserWhere(gate: DealGate): Prisma.UserWhereInput {
  return { creatorMemberships: { some: { brandId: gate.orgId } } };
}

/**
 * A write lands only while the student is still on this org's roster. Every
 * coach write re-checks it at write time (the gate's read is earlier), so a
 * student who leaves mid-request is not written to.
 */
function onRoster(gate: DealGate): Prisma.CampaignWhereInput {
  return { user: rosterUserWhere(gate) };
}

/** Every deal of this student the coach may edit, by name. */
export async function coachEditableDeals(gate: DealGate, creatorId: string): Promise<CoachDealTerms[]> {
  if (gate.orgKind !== "COMMUNITY") return [];
  const rows = await prisma.campaign.findMany({
    where: coachEditableDealWhere(gate, creatorId),
    select: COACH_DEAL_SELECT,
    orderBy: { name: "asc" },
  });
  return rows.map(toDealTerms);
}

/** The student's archived coach-editable deals, newest first. */
export async function coachArchivedDeals(gate: DealGate, creatorId: string): Promise<ArchivedDeal[]> {
  if (gate.orgKind !== "COMMUNITY") return [];
  const rows = await prisma.campaign.findMany({
    where: coachArchivedDealWhere(gate, creatorId),
    select: { id: true, name: true, archivedAt: true },
    orderBy: { archivedAt: "desc" },
  });
  return rows.map((r) => ({ id: r.id, name: r.name, archivedAt: (r.archivedAt ?? new Date(0)).toISOString() }));
}

/** One editable deal, or null (the route's 404). */
export async function findCoachEditableDeal(
  gate: DealGate,
  creatorId: string,
  campaignId: string,
): Promise<CoachDealRow | null> {
  return prisma.campaign.findFirst({
    where: { ...coachEditableDealWhere(gate, creatorId), id: campaignId },
    select: COACH_DEAL_SELECT,
  });
}

// ─── parse ──────────────────────────────────────────────────────────────────

/**
 * The student's own field rules (`dealPatchSchema`) for every field a coach
 * writes. Two coach-side narrowings, never a widening: a name is trimmed and
 * may not be blank (the create path refuses a blank name too), and a cleared
 * description may arrive as null (the editor sends it) and is stored as "", as
 * the student's own clear stores it.
 */
const coachDealFieldsSchema = dealPatchSchema.pick(EDITABLE_TRUE).extend({
  name: z.string().trim().min(1, "Name is required").max(80).optional(),
  description: z
    .string()
    .max(500)
    .nullable()
    .optional()
    .transform((v) => (v === null ? "" : v)),
});

/** The coach's edit: those fields, strict, plus the version. */
const editSchema = coachDealFieldsSchema
  .extend({ expectedUpdatedAt: z.string().datetime() })
  .strict()
  .refine((v) => DEAL_EDITABLE_FIELDS.some((f) => v[f] !== undefined), "Nothing to change");

export type MemberDealEditInput = z.infer<typeof editSchema>;

/**
 * A coach's edits to an open deal they join FOR a student (lib/org/member-deal-join.ts):
 * the same fields and bounds as the coach's edit, strict. The creator join
 * route's own body (app/api/campaigns/joinable/[id]/join) mirrors these same
 * `dealPatchSchema` bounds, so a coach-joined replica and a self-joined one
 * accept the same values; the coach never writes the student's private notes.
 */
export const coachJoinEditsSchema = coachDealFieldsSchema.strict();

/** The fields of a new deal that are pay: every editable field the create's own five leave out. */
const CREATE_FIELDS = ["name", "description", "color", "defaultHashtags", "dailyVideos"] as const;
const DEAL_PAY_FIELDS = DEAL_EDITABLE_FIELDS.filter(
  (f): f is Exclude<DealEditableField, (typeof CREATE_FIELDS)[number]> =>
    !(CREATE_FIELDS as readonly string[]).includes(f),
);
const PAY_TRUE = Object.fromEntries(DEAL_PAY_FIELDS.map((f) => [f, true])) as {
  [K in (typeof DEAL_PAY_FIELDS)[number]]: true;
};

/** Account ids the coach picked (at most 50 on one create or join): optional, deduplicated. */
export const accountIdsSchema = z
  .array(z.string().min(1))
  .max(50)
  .optional()
  .transform((ids) => (ids ? [...new Set(ids)] : []));

/**
 * A new deal: the create's five fields, every pay field (the student's own
 * PATCH rules) and the accounts to put on it. Strict.
 */
const createSchema = dealCreateSchema
  .extend(dealPatchSchema.pick(PAY_TRUE).shape)
  .extend({ accountIds: accountIdsSchema })
  .strict();

export type MemberDealCreateBody = z.infer<typeof createSchema>;
export type MemberDealCreateInput = Omit<MemberDealCreateBody, "accountIds">;

export function parseMemberDealCreate(
  body: unknown,
): { input: MemberDealCreateBody; error: null } | { input: null; error: string } {
  const parsed = createSchema.safeParse(body);
  return parsed.success ? { input: parsed.data, error: null } : { input: null, error: zodSentence(parsed.error) };
}

/** A coach body's first zod issue as one sentence (the 400's `error`). */
export function zodSentence(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue?.code === "unrecognized_keys") return `Unknown field: ${issue.keys.join(", ")}`;
  const path = issue?.path.join(".");
  return path ? `${path}: ${issue.message}` : (issue?.message ?? "Invalid body");
}

function fieldErrorSentence(error: DealFieldErrors): string {
  if (typeof error === "string") return error;
  const [field, messages] = Object.entries(error).find(([, m]) => m && m.length > 0) ?? [];
  return field ? `${field}: ${messages![0]}` : "Invalid body";
}

export function parseMemberDealEdit(
  body: unknown,
): { input: MemberDealEditInput; error: null } | { input: null; error: string } {
  const parsed = editSchema.safeParse(body);
  return parsed.success ? { input: parsed.data, error: null } : { input: null, error: zodSentence(parsed.error) };
}

// ─── edit ───────────────────────────────────────────────────────────────────

export type MemberDealEditResult =
  | { kind: "ok"; deal: CoachDealTerms }
  | { kind: "invalid"; error: string }
  | { kind: "conflict"; message: string };

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function logCoachWrite(what: string, gate: ActorGate, creatorId: string, extra: string) {
  // Silent by owner ruling (2026-10-29: "Silent"): no bell, email or Discord.
  console.info(
    `[member-deal-edit] ${what} org=${gate.orgId} actor=${gate.userId} creator=${creatorId} ${extra}`,
  );
}

/**
 * The compare-and-set edit (module doc). `deal` is the row
 * {@link findCoachEditableDeal} returned for this gate. Only changed fields are
 * written, so a save that changes nothing writes nothing and leaves the Drive
 * auto-post times alone.
 */
export async function applyMemberDealEdit(args: {
  gate: ActorGate;
  creatorId: string;
  deal: CoachDealRow;
  input: MemberDealEditInput;
}): Promise<MemberDealEditResult> {
  const { gate, creatorId, deal, input } = args;
  if (new Date(input.expectedUpdatedAt).getTime() !== deal.updatedAt.getTime()) {
    return { kind: "conflict", message: DEAL_CHANGED_MESSAGE };
  }

  const current = toDealEditableValues(deal);
  const changed: Partial<Record<DealEditableField, unknown>> = {};
  for (const field of DEAL_EDITABLE_FIELDS) {
    const next = input[field];
    if (next === undefined) continue;
    const now = field === "description" ? (current.description ?? "") : current[field];
    if (!sameValue(next, now)) changed[field] = next;
  }
  const fields = Object.keys(changed);
  if (fields.length === 0) return { kind: "ok", deal: toDealTerms(deal) };

  const result = await applyCreatorDealPatch({
    ownerUserId: creatorId,
    campaignId: deal.id,
    body: changed,
    expectedUpdatedAt: deal.updatedAt,
    scopeWhere: { ...coachEditableDealWhere(gate, creatorId), ...onRoster(gate) },
  });
  switch (result.kind) {
    case "ok":
      logCoachWrite("edit", gate, creatorId, `deal=${deal.id} fields=${fields.join(",")}`);
      return { kind: "ok", deal: toDealTerms(result.campaign) };
    case "invalid":
      return { kind: "invalid", error: fieldErrorSentence(result.error) };
    case "name-taken":
      return { kind: "conflict", message: DEAL_NAME_TAKEN_MESSAGE };
    // The row left the editable set (archived, brand-linked, the student left
    // the roster) after it was read: it changed since the coach opened it.
    case "not-found":
    case "conflict":
      return { kind: "conflict", message: DEAL_CHANGED_MESSAGE };
  }
}

// ─── create ─────────────────────────────────────────────────────────────────

export type MemberDealCreateResult =
  /** `payError`: the deal was made but its pay did not save (it changed or left the roster mid-request). */
  | { kind: "ok"; deal: CoachDealTerms; payError?: string }
  | { kind: "invalid"; error: string }
  | { kind: "name-taken" }
  | { kind: "cap"; message: string }
  | { kind: "not-found" };

/** The student's display name, for a third-person sentence. */
export async function studentName(creatorId: string, db: Pick<typeof prisma, "user"> = prisma): Promise<string> {
  const user = await db.user.findUnique({ where: { id: creatorId }, select: { name: true, email: true } });
  return user ? resolveCreatorDisplayName(user.name, user.email) : "This student";
}

/**
 * A new personal UGC deal owned by the STUDENT, under the student's plan cap
 * (createCreatorDeal: cap check and create in one transaction under the
 * student's deal-cap lock), then its pay through the student's own edit path
 * (applyCreatorDealPatch). The pay is checked BEFORE the create, so a bad pay
 * structure makes no deal. Accounts are lib/org/member-deal-join.ts's.
 */
export async function createMemberDeal(args: {
  gate: ActorGate;
  creatorId: string;
  input: MemberDealCreateInput;
}): Promise<MemberDealCreateResult> {
  const { gate, creatorId, input } = args;
  const given = (fields: readonly (keyof MemberDealCreateInput)[]) =>
    Object.fromEntries(fields.filter((f) => input[f] !== undefined).map((f) => [f, input[f]]));
  const create = given(CREATE_FIELDS) as Pick<MemberDealCreateInput, (typeof CREATE_FIELDS)[number]>;
  const pay = given(DEAL_PAY_FIELDS);
  const payFields = Object.keys(pay);

  // The same COMBINED_FLAT guard applyCreatorDealPatch runs, on the same
  // resulting values: a new row has no CPM rate or tiers of its own.
  if (
    input.tierEvaluationMode === "COMBINED_FLAT" &&
    violatesFlatMonotonicRates({ cpmRate: input.cpmRate ?? null, cpmTiers: input.cpmTiers ?? null })
  ) {
    return { kind: "invalid", error: FLAT_DECREASING_RATE_MESSAGE };
  }

  const result = await createCreatorDeal({
    ownerUserId: creatorId,
    ownerWhere: rosterUserWhere(gate),
    ...create,
  });
  switch (result.kind) {
    case "ok": {
      logCoachWrite(
        "create",
        gate,
        creatorId,
        `deal=${result.campaign.id}${payFields.length ? ` pay=${payFields.join(",")}` : ""}`,
      );
      if (payFields.length === 0) return { kind: "ok", deal: toDealTerms(result.campaign) };
      const patched = await applyCreatorDealPatch({
        ownerUserId: creatorId,
        campaignId: result.campaign.id,
        body: pay,
        // Compare-and-set on the version just made, like every coach edit.
        expectedUpdatedAt: result.campaign.updatedAt,
        scopeWhere: { ...coachEditableDealWhere(gate, creatorId), ...onRoster(gate) },
      });
      if (patched.kind === "ok") return { kind: "ok", deal: toDealTerms(patched.campaign) };
      // ponytail: create then pay is two writes (createCreatorDeal takes no
      // pay). Only a mid-request change (the student edited it, or left the
      // roster) can land here; the deal stays, and the coach is told.
      return {
        kind: "ok",
        deal: toDealTerms(result.campaign),
        payError: patched.kind === "invalid" ? fieldErrorSentence(patched.error) : DEAL_CHANGED_MESSAGE,
      };
    }
    case "cap":
      return { kind: "cap", message: coachDealCapSentence(await studentName(creatorId), result) };
    case "invalid":
      return { kind: "invalid", error: fieldErrorSentence(result.error) };
    case "name-taken":
    case "not-found":
      return result;
  }
}

// ─── archive / restore ──────────────────────────────────────────────────────

/** Archive one coach-editable deal (lib/campaign-archive.ts, marked MANUAL). No hard delete. */
export async function archiveMemberDeal(args: {
  gate: ActorGate;
  creatorId: string;
  campaignId: string;
}): Promise<{ kind: "ok" } | { kind: "not-found" }> {
  const { gate, creatorId, campaignId } = args;
  const deal = await prisma.campaign.findFirst({
    where: { ...coachEditableDealWhere(gate, creatorId), ...onRoster(gate), id: campaignId },
    select: { id: true },
  });
  if (!deal) return { kind: "not-found" };
  // ponytail: the roster is checked one read before the archive write, not in
  // it (archiveCampaign is the student's own path). Scope that write too if a
  // millisecond leave-and-archive ever matters.
  const { ok } = await archiveCampaign(creatorId, campaignId);
  if (!ok) return { kind: "not-found" };
  logCoachWrite("archive", gate, creatorId, `deal=${campaignId}`);
  return { kind: "ok" };
}

export type MemberDealRestoreResult =
  | { kind: "ok" }
  | { kind: "not-found" }
  | { kind: "cap"; message: string }
  | { kind: "refused"; message: string };

/**
 * Restore one archived coach-editable deal. The STUDENT's cap applies, as on
 * their own restore; the count and the restore run under the student's
 * deal-cap lock, so a coach restore and a create cannot both take the last slot.
 */
export async function restoreMemberDeal(args: {
  gate: ActorGate;
  creatorId: string;
  campaignId: string;
}): Promise<MemberDealRestoreResult> {
  const { gate, creatorId, campaignId } = args;
  // An active deal may already use the archived deal's name (create allows reusing
  // an archived name): the (userId, name) partial unique index then throws P2002 on
  // the un-archive. Catch it outside the transaction (it is already rolled back)
  // and answer with the same name-taken sentence, mapped to 409 by the route.
  let result: MemberDealRestoreResult;
  try {
    result = await prisma.$transaction(async (tx): Promise<MemberDealRestoreResult> => {
      await acquireDealCapLock(tx, creatorId);
      const target = await tx.campaign.findFirst({
        where: { ...coachArchivedDealWhere(gate, creatorId), ...onRoster(gate), id: campaignId },
        select: { masterCampaignId: true, brandId: true, isMaster: true, isJoinable: true },
    });
    if (!target) return { kind: "not-found" };

    if (countsTowardDealCap(creatorId, target)) {
      const cap = await dealCapStatus(creatorId, tx);
      if (cap && !cap.allowed) {
        const name = await studentName(creatorId, tx);
        return {
          kind: "cap",
          message: coachDealCapSentence(name, { ...cap, reason: cap.trialEnded ? "TRIAL_ENDED" : "LIMIT" }),
        };
      }
    }
    const restored = await restoreCampaign(creatorId, campaignId, tx);
    if (restored.ok) return { kind: "ok" };
    return restored.error ? { kind: "refused", message: restored.error } : { kind: "not-found" };
    });
  } catch (err) {
    if (typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002") {
      return { kind: "refused", message: DEAL_NAME_TAKEN_MESSAGE };
    }
    throw err;
  }
  if (result.kind === "ok") logCoachWrite("restore", gate, creatorId, `deal=${campaignId}`);
  return result;
}

/**
 * The writes behind a community coach's "Add a UGC deal" popup, for a student
 * (owner, 2026-11-04: "why isn't there a selector of pre-existing open deals?
 * It should just match the same type of flow as when you create a normal UGC
 * campaign traditionally on the creator side").
 *
 * JOIN ({@link joinMemberDeal}): the open deals the STUDENT can join, computed
 * for the student by the creator's own list (lib/campaign/joinable-list.ts),
 * so a coach can only join what the student would see: never a community, never
 * a deal the student already holds. The join is the creator's own commit,
 * finishJoinOpenCampaign, run for the STUDENT (never the coach) under its
 * per-creator lock and in-transaction re-validation. A join never counts toward
 * the plan cap. A brand-sponsored deal takes no edits: the brand sets its terms.
 * A coach never LINKS: if the student already has an active deal with the name
 * the replica would take, the join is refused ("rename theirs first") before the
 * creator's link branch can re-point it. A retry of a join whose replica already
 * committed binds the picked accounts (idempotent), as the creator route does,
 * but only on a deal still on the student's open list (held deals kept) and
 * only when the replica already carries the edits asked for.
 *
 * CREATE ({@link createMemberDealWithAccounts}): createMemberDeal
 * (lib/org/member-deal-edit.ts) with the pay and accounts in the same request.
 *
 * Both answer the account refusals a coach can know before the deal exists
 * first, so a refused account makes no deal and no replica.
 *
 * ACCOUNTS: both put the picked accounts on the new deal through the coach's
 * own assign rules (lib/org/member-account-edit.ts bindStudentAccountsToDeal).
 * A refusal AFTER the deal is committed is reported per account (`bindErrors`)
 * and never undoes the deal.
 *
 * SILENT (owner, 2026-10-29): no bell, email or Discord. One console.info line.
 */
import { isDeepStrictEqual } from "node:util";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { finishJoinOpenCampaign } from "@/lib/campaign/finish-join-campaign";
import { listJoinableDeals, toCoachJoinableDeal } from "@/lib/campaign/joinable-list";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";
import { toDealEditableValues } from "@/lib/campaigns/deal-write";
import {
  accountIdsSchema,
  COACH_DEAL_SELECT,
  coachJoinEditsSchema,
  createMemberDeal,
  parseMemberDealCreate,
  studentName,
  toDealTerms,
  zodSentence,
  type CoachDealRow,
  type CoachDealTerms,
  type DealGate,
  type MemberDealCreateResult,
} from "@/lib/org/member-deal-edit";
import {
  bindStudentAccountsToDeal,
  refuseStudentAccountsForNewDeal,
  type AccountRefusal,
} from "@/lib/org/member-account-edit";
import type { AccountBindError, JoinableDeal } from "@/lib/org/coach-joinable-types";
import { adminControlledCampaignWriteResponse } from "@/lib/connected-account/campaign-bind-guard";

type ActorGate = DealGate & { userId: string };

export const BRAND_SETS_TERMS_MESSAGE = "The brand sets this UGC deal's terms.";
/** The join's 404: the deal is not on the student's open list (closed, gone, or never theirs to join). */
export const UGC_DEAL_NOT_OPEN = "This UGC deal is no longer open.";

/** The coach assign route's statuses and sentences, for a picked account (create and join). */
export function accountRefusalResponse(refusal: AccountRefusal): NextResponse {
  switch (refusal.kind) {
    case "account-not-found":
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    case "locked":
      return NextResponse.json({ error: refusal.message }, { status: 403 });
    case "bind-refused":
      return adminControlledCampaignWriteResponse(refusal.refusal);
    case "conflict":
      return NextResponse.json({ error: refusal.message }, { status: 409 });
  }
}

/**
 * The open deals this student can join, for the coach's picker. Only a
 * community gate sees any. Each row carries EVERY pay value of the master
 * (DEAL_EDITABLE_FIELDS), not only the creator card's six: the panel prefills
 * from them and diffs against them, so a field the list left out would show a
 * default the replica does not get.
 */
export async function coachJoinableDeals(gate: DealGate, creatorId: string): Promise<JoinableDeal[]> {
  if (gate.orgKind !== "COMMUNITY") return [];
  const masters = await listJoinableDeals(creatorId);
  if (masters.length === 0) return [];
  const rows = await prisma.campaign.findMany({
    where: { id: { in: masters.map((m) => m.id) } },
    select: COACH_DEAL_SELECT,
  });
  const terms = new Map(rows.map((r) => [r.id, toDealEditableValues(r)]));
  const deals = await Promise.all(
    masters.map(async (m): Promise<JoinableDeal | null> => {
      const t = terms.get(m.id);
      // Gone between the two reads: not joinable any more.
      if (!t) return null;
      return {
        ...(await toCoachJoinableDeal(m)),
        viewBonusMode: t.viewBonusMode,
        cpmTiers: t.cpmTiers ?? [],
        cpmMode: t.cpmMode,
        cpmMinViews: t.cpmMinViews,
        tierEvaluationMode: t.tierEvaluationMode,
        viewAggregationMode: t.viewAggregationMode,
        viewFreezeDays: t.viewFreezeDays,
        retainerEnabled: t.retainerEnabled,
        retainerAmount: t.retainerAmount,
        flatRateEnabled: t.flatRateEnabled,
        flatRateAmount: t.flatRateAmount,
      };
    }),
  );
  return deals.filter((d): d is JoinableDeal => d !== null);
}

// ─── join ───────────────────────────────────────────────────────────────────

const joinSchema = z
  .object({
    masterId: z.string().min(1),
    edits: coachJoinEditsSchema.optional(),
    accountIds: accountIdsSchema,
  })
  .strict();

/** A joined brand deal: the coach can't edit it, so only what names it. */
export type JoinedBrandDeal = { id: string; name: string; brandSponsored: true; updatedAt: string };
export type JoinedDeal = JoinedBrandDeal | (CoachDealTerms & { brandSponsored: false });

export type MemberDealJoinResult =
  | { kind: "ok"; deal: JoinedDeal; bindErrors: AccountBindError[] }
  | { kind: "invalid"; error: string }
  | { kind: "not-found" }
  | { kind: "already-joined"; message: string }
  | { kind: "name-taken"; message: string }
  | { kind: "refused"; message: string }
  | { kind: "account-refused"; refusal: AccountRefusal };

/**
 * Join one open deal FOR the student (module doc). Every refusal before the
 * join writes nothing; account refusals after it are `bindErrors`.
 */
export async function joinMemberDeal(args: {
  gate: ActorGate;
  creatorId: string;
  body: unknown;
}): Promise<MemberDealJoinResult> {
  const { gate, creatorId } = args;
  if (gate.orgKind !== "COMMUNITY") return { kind: "not-found" };
  const parsed = joinSchema.safeParse(args.body);
  if (!parsed.success) return { kind: "invalid", error: zodSentence(parsed.error) };
  const { masterId, accountIds } = parsed.data;
  const edits = parsed.data.edits ?? {};

  // The student's open list, held deals kept: a deal they could never join (a
  // community, a closed or archived master) is 404 even if they hold a replica
  // of it, so a retry below can only bind on a deal a coach could have joined.
  const [master] = await listJoinableDeals(creatorId, { onlyId: masterId, includeHeld: true });
  if (!master) return { kind: "not-found" };

  const sponsored = isBrandSponsoredCampaign(master);
  if (sponsored && Object.values(edits).some((v) => v !== undefined)) {
    return { kind: "invalid", error: BRAND_SETS_TERMS_MESSAGE };
  }

  // Already held. A retry that picks accounts still binds them: the first
  // attempt may have died after the replica committed (the join's post-commit
  // steps can throw).
  const held = await prisma.campaign.findFirst({
    where: { userId: creatorId, masterCampaignId: master.id, isMaster: false, archivedAt: null },
    select: COACH_DEAL_SELECT,
  });
  if (held) return retryJoin({ gate, creatorId, masterId: master.id, replica: held, sponsored, accountIds, edits });

  // The creator's join LINKS a same-name deal of the student's (re-points it
  // onto the master, overwrites its pay, keeps every account on it) instead of
  // making a new one. That is the student's call, never a coach's: it would put
  // tracking-only accounts on a brand-sponsored deal, take a deal the coach can
  // edit under a master, and rewrite a brand deal the coach can never edit. The
  // link commits inside finishJoinOpenCampaign, so refuse BEFORE it.
  const clash = await prisma.campaign.findFirst({
    where: {
      userId: creatorId,
      name: sponsored ? master.name : (edits.name ?? master.name),
      archivedAt: null,
      id: { not: master.id },
    },
    select: { id: true },
  });
  if (clash) return { kind: "name-taken", message: await nameTaken(creatorId) };

  // The account refusals a coach can know before the join, as the create does:
  // a refused account makes no replica (a join is the harder write to undo).
  const refusal = await refuseStudentAccountsForNewDeal({ gate, creatorId, accountIds, target: master });
  if (refusal) return { kind: "account-refused", refusal };

  let joined: Awaited<ReturnType<typeof finishJoinOpenCampaign>>;
  try {
    joined = await finishJoinOpenCampaign({ creatorId, masterCampaignId: master.id, edits, refuseLink: true });
  } catch (err) {
    // A same-name deal made between the check above and the insert (the
    // create takes a different lock than the join): the partial unique refuses
    // it and the transaction rolls back. Say so, not 500.
    if ((err as { code?: string } | null)?.code === "P2002") {
      return { kind: "name-taken", message: await nameTaken(creatorId) };
    }
    throw err;
  }
  if (!joined.ok) {
    switch (joined.code) {
      case "MASTER_NOT_FOUND":
      case "OWN_CAMPAIGN":
        return { kind: "not-found" };
      case "NAME_CONFLICT":
        return { kind: "name-taken", message: await nameTaken(creatorId) };
      case "PAY_INVALID":
        return { kind: "invalid", error: joined.message };
      // Unreachable through the list (a replica never counts toward the cap,
      // and the list is empty for a non-creator), kept closed.
      case "NOT_CREATOR":
      case "PLAN_CAP":
        return { kind: "refused", message: `${await studentName(creatorId)} can't join this UGC deal.` };
    }
  }
  // A concurrent join committed first (the in-transaction prior-replica check).
  if (joined.status === "already-joined") {
    return retryJoin({ gate, creatorId, masterId: master.id, replica: joined.campaign, sponsored, accountIds, edits });
  }
  // refuseLink makes the join itself answer NAME_CONFLICT for a same-name row
  // that appears after the check above, so "linked" cannot happen here; kept
  // as a loud backstop.
  if (joined.status === "linked") {
    console.error(
      `[member-deal-join] LINKED an existing deal on a coach join creator=${creatorId} master=${master.id} deal=${joined.campaign.id}`,
    );
  }
  return answerJoin({ gate, creatorId, masterId: master.id, replica: joined.campaign, sponsored, accountIds, status: joined.status });
}

/**
 * The student already holds this deal. Binding the picked accounts is the only
 * thing left to do, and only when the replica already carries every edit asked
 * for (a true retry). Otherwise it is a second join with other terms, and 409
 * says the deal is already theirs instead of a success that dropped the edits.
 */
async function retryJoin(args: {
  gate: ActorGate;
  creatorId: string;
  masterId: string;
  replica: CoachDealRow;
  sponsored: boolean;
  accountIds: string[];
  edits: Record<string, unknown>;
}): Promise<MemberDealJoinResult> {
  const { replica, accountIds, edits } = args;
  if (accountIds.length === 0 || !carriesEdits(edits, replica)) {
    return { kind: "already-joined", message: await alreadyJoined(args.creatorId) };
  }
  return answerJoin({ ...args, status: "already-joined" });
}

/** [] and null are the same empty tier list on a deal row. */
const emptyAsNull = (v: unknown) => (Array.isArray(v) && v.length === 0 ? null : v);

function carriesEdits(edits: Record<string, unknown>, replica: CoachDealRow): boolean {
  const have = toDealTerms(replica) as unknown as Record<string, unknown>;
  return Object.entries(edits).every(
    ([k, v]) => v === undefined || isDeepStrictEqual(emptyAsNull(v), emptyAsNull(have[k])),
  );
}

/** Bind the picked accounts to the student's replica, then shape the answer. */
async function answerJoin(args: {
  gate: ActorGate;
  creatorId: string;
  masterId: string;
  replica: CoachDealRow;
  sponsored: boolean;
  accountIds: string[];
  status: string;
}): Promise<MemberDealJoinResult> {
  const { gate, creatorId, masterId, replica, sponsored, accountIds } = args;
  console.info(
    `[member-deal-join] join org=${gate.orgId} actor=${gate.userId} creator=${creatorId} master=${masterId} deal=${replica.id} status=${args.status} accounts=${accountIds.length}`,
  );

  const { bindErrors } = accountIds.length
    ? await bindStudentAccountsToDeal({
        gate,
        creatorId,
        campaignId: replica.id,
        accountIds,
        // The student's own live replica of THIS master. A brand replica is
        // outside the coach-editable set, so the default target would refuse it.
        targetWhere: { userId: creatorId, masterCampaignId: masterId, isMaster: false, archivedAt: null },
      })
    : { bindErrors: [] };

  const deal: JoinedDeal = sponsored
    ? { id: replica.id, name: replica.name, brandSponsored: true, updatedAt: replica.updatedAt.toISOString() }
    : { ...toDealTerms(replica), brandSponsored: false };
  return { kind: "ok", deal, bindErrors };
}

async function nameTaken(creatorId: string): Promise<string> {
  return `${await studentName(creatorId)} already has a UGC deal with this name. Rename theirs first, then join.`;
}

async function alreadyJoined(creatorId: string): Promise<string> {
  return `${await studentName(creatorId)} is already on this UGC deal.`;
}

// ─── create ─────────────────────────────────────────────────────────────────

export type MemberDealCreateWithAccountsResult =
  | Exclude<MemberDealCreateResult, { kind: "ok" }>
  | (Extract<MemberDealCreateResult, { kind: "ok" }> & { bindErrors: AccountBindError[] })
  | { kind: "account-refused"; refusal: AccountRefusal };

/**
 * A new personal deal for the student with its pay and accounts, from one
 * request (module doc). Order: the body, the account refusals, then the create.
 */
export async function createMemberDealWithAccounts(args: {
  gate: ActorGate;
  creatorId: string;
  body: unknown;
}): Promise<MemberDealCreateWithAccountsResult> {
  const { gate, creatorId } = args;
  const parsed = parseMemberDealCreate(args.body);
  if (parsed.error !== null) return { kind: "invalid", error: parsed.error };
  const { accountIds, ...input } = parsed.input;

  const refusal = await refuseStudentAccountsForNewDeal({ gate, creatorId, accountIds });
  if (refusal) return { kind: "account-refused", refusal };

  const created = await createMemberDeal({ gate, creatorId, input });
  if (created.kind !== "ok") return created;
  const { bindErrors } = accountIds.length
    ? await bindStudentAccountsToDeal({ gate, creatorId, campaignId: created.deal.id, accountIds })
    : { bindErrors: [] };
  return { ...created, bindErrors };
}

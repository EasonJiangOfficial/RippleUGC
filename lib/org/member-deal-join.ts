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
 *
 * CREATE ({@link createMemberDealWithAccounts}): createMemberDeal
 * (lib/org/member-deal-edit.ts) with the pay and accounts in the same request.
 * The account refusals a coach can know before the deal exists are answered
 * first, so a refused account makes no deal.
 *
 * ACCOUNTS: both put the picked accounts on the new deal through the coach's
 * own assign rules (lib/org/member-account-edit.ts bindStudentAccountsToDeal).
 * A refusal AFTER the deal is committed is reported per account (`bindErrors`)
 * and never undoes the deal.
 *
 * SILENT (owner, 2026-10-29): no bell, email or Discord. One console.info line.
 */
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { finishJoinOpenCampaign } from "@/lib/campaign/finish-join-campaign";
import { listJoinableDeals, toCoachJoinableDeal } from "@/lib/campaign/joinable-list";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";
import {
  accountIdsSchema,
  coachJoinEditsSchema,
  createMemberDeal,
  parseMemberDealCreate,
  studentName,
  toDealTerms,
  zodSentence,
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

type ActorGate = DealGate & { userId: string };

export const BRAND_SETS_TERMS_MESSAGE = "The brand sets this UGC deal's terms.";
export const UGC_DEAL_NOT_FOUND = "UGC deal not found";

/** The open deals this student can join, for the coach's picker. Only a community gate sees any. */
export async function coachJoinableDeals(gate: DealGate, creatorId: string): Promise<JoinableDeal[]> {
  if (gate.orgKind !== "COMMUNITY") return [];
  return Promise.all((await listJoinableDeals(creatorId)).map(toCoachJoinableDeal));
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
  | { kind: "refused"; message: string };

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

  const [master] = await listJoinableDeals(creatorId, { onlyId: masterId });
  if (!master) {
    // Off the list because the student already holds it: say so, not 404.
    const held = await prisma.campaign.findFirst({
      where: { userId: creatorId, masterCampaignId: masterId, archivedAt: null },
      select: { id: true },
    });
    return held ? { kind: "already-joined", message: await alreadyJoined(creatorId) } : { kind: "not-found" };
  }

  const sponsored = isBrandSponsoredCampaign(master);
  if (sponsored && Object.values(edits).some((v) => v !== undefined)) {
    return { kind: "invalid", error: BRAND_SETS_TERMS_MESSAGE };
  }

  const joined = await finishJoinOpenCampaign({ creatorId, masterCampaignId: master.id, edits });
  if (!joined.ok) {
    switch (joined.code) {
      case "MASTER_NOT_FOUND":
      case "OWN_CAMPAIGN":
        return { kind: "not-found" };
      case "NAME_CONFLICT":
        return {
          kind: "name-taken",
          message: `${await studentName(creatorId)} already has a UGC deal with this name. Rename theirs first, then join.`,
        };
      case "PAY_INVALID":
        return { kind: "invalid", error: joined.message };
      // Unreachable through the list (a replica never counts toward the cap,
      // and the list is empty for a non-creator), kept closed.
      case "NOT_CREATOR":
      case "PLAN_CAP":
        return { kind: "refused", message: `${await studentName(creatorId)} can't join this UGC deal.` };
    }
  }
  if (joined.status === "already-joined") {
    return { kind: "already-joined", message: await alreadyJoined(creatorId) };
  }

  const replica = joined.campaign;
  console.info(
    `[member-deal-join] join org=${gate.orgId} actor=${gate.userId} creator=${creatorId} master=${master.id} deal=${replica.id} status=${joined.status} accounts=${accountIds.length}`,
  );

  const { bindErrors } = accountIds.length
    ? await bindStudentAccountsToDeal({
        gate,
        creatorId,
        campaignId: replica.id,
        accountIds,
        // The student's own live replica of THIS master. A brand replica is
        // outside the coach-editable set, so the default target would refuse it.
        targetWhere: { userId: creatorId, masterCampaignId: master.id, isMaster: false, archivedAt: null },
      })
    : { bindErrors: [] };

  const deal: JoinedDeal = sponsored
    ? { id: replica.id, name: replica.name, brandSponsored: true, updatedAt: replica.updatedAt.toISOString() }
    : { ...toDealTerms(replica), brandSponsored: false };
  return { kind: "ok", deal, bindErrors };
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

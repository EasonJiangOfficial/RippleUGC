/**
 * Admin VA↔creator assignment routes (platform-wide).
 *
 * ═══ THIS IS THE ROSTER-ADMISSION SURFACE (spec Q17) ═══════════════════════
 * Everywhere else in the managed chain, "may this creator be managed?" is a
 * MEMBERSHIP question answered by a VaAssignment row. HERE it cannot be — this
 * route is what CREATES that row, so keying its candidate pool on membership
 * would make the roster unreachable: nobody could ever be added.
 *
 * So this one surface asks the ENTITLEMENT question instead: is the creator on a
 * tier that includes the managed-service entitlements — PRO or MAX (Q17). It
 * used to ask `plan === "ULTRA"`, which was both the entitlement AND the
 * membership because the tier conflated them.
 *
 * ⚠️ AND IT MUST RESOLVE THE EFFECTIVE PLAN, NOT THE STORED COLUMN. The old
 * ULTRA filter was safe as a raw `where` because ULTRA was never trial-derived.
 * PRO/MAX are not: 135 of production's 140 MAX rows are trial-created, and a
 * lapsed trial still STORES `MAX` while resolving to FREE. A raw
 * `plan: { in: ["PRO","MAX"] }` here would offer expired trials as assignable
 * managed clients. The DB filter below is therefore a documented SUPERSET and
 * the authoritative check is re-applied in JS with `effectivePlan`.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { acquireCreatorLifecycleLock } from "@/lib/creator-lifecycle-lock";
import { VA_ROLE, VA_MAX_CREATORS, resolveVaMaxCreators } from "@/lib/va/auth";
import { countAssignmentsByVa } from "@/lib/ultra/capacity";
import {
  checkVaCapacity,
  capacityRejectionMessage,
} from "@/lib/ultra/va-capacity";
import { isPlatformOrgId } from "@/lib/platform-org";
import { demoteUltraDriveFolders } from "@/lib/drive/demote-ultra-folders";
import {
  EFFECTIVE_PLAN_SELECT,
  isProTierFeatureEligible,
  PRO_TIER_PLANS,
  type EffectivePlanUser,
} from "@/lib/plan";

/**
 * DB pre-filter for creators who MIGHT be entitled to the managed service — a
 * SUPERSET, never the authority (see the module header). Re-apply
 * {@link isManagedEntitledCreator} in JS on every row this returns.
 */
const MANAGED_ENTITLED_PRE_FILTER: Prisma.UserWhereInput = {
  plan: { in: [...PRO_TIER_PLANS] },
  role: "CREATOR",
};

/**
 * THE entitlement gate. Resolves the effective plan; never reads the column.
 *
 * isProTierFeatureEligible, NOT a raw isProTierPlan(effectivePlan(...)) check
 * (2026-08-15 fix): effectivePlan resolves an ACTIVE trial to MAX, so the raw
 * check offered free-trial creators as assignable candidates and let the admin
 * assign route hand them a real human VA. See that predicate's docblock
 * (lib/plan-entitlement.ts) for the full incident.
 */
function isManagedEntitledCreator(user: EffectivePlanUser): boolean {
  return isProTierFeatureEligible(user);
}

/** GET — all VAs, managed-eligible creators, and current assignments. */
export async function GET() {
  const { error } = await requireAdmin();
  if (error) return error;

  const [vaMembers, candidateCreators, assignments] = await Promise.all([
    prisma.brandTeamMember.findMany({
      where: { role: VA_ROLE },
      select: {
        brandId: true,
        userId: true,
        user: { select: { name: true, email: true } },
        brand: { select: { brandName: true } },
      },
      orderBy: { invitedAt: "asc" },
    }),
    prisma.user.findMany({
      where: MANAGED_ENTITLED_PRE_FILTER,
      select: { id: true, name: true, email: true, ...EFFECTIVE_PLAN_SELECT },
      orderBy: { email: "asc" },
    }),
    prisma.vaAssignment.findMany({
      select: { id: true, vaUserId: true, creatorUserId: true },
    }),
  ]);

  const countsByVa = countAssignmentsByVa(assignments);

  // Per-VA configurable cap — the tab renders each VA's OWN maxCreators (not the
  // constant). VAs without a profile row fall back to the default via
  // resolveVaMaxCreators(null).
  const profiles = await prisma.vaProfile.findMany({
    where: { vaUserId: { in: vaMembers.map((m) => m.userId) } },
    select: { vaUserId: true, maxCreators: true },
  });
  const maxByVa = new Map(profiles.map((p) => [p.vaUserId, p.maxCreators]));

  return NextResponse.json({
    vas: vaMembers.map((m) => ({
      userId: m.userId,
      name: m.user.name,
      email: m.user.email,
      orgName: m.brand.brandName,
      assignedCount: countsByVa.get(m.userId) ?? 0,
      maxCreators: resolveVaMaxCreators(
        maxByVa.has(m.userId) ? { maxCreators: maxByVa.get(m.userId)! } : null,
      ),
    })),
    // Re-apply the authoritative gate in JS — the DB filter above is a superset
    // that still contains lapsed MAX trials (see the module header). Strip the
    // effective-plan inputs back out so the response shape is unchanged.
    creators: candidateCreators
      .filter((c) => isManagedEntitledCreator(c))
      .map((c) => ({ id: c.id, name: c.name, email: c.email })),
    assignments: assignments.map((a) => ({
      id: a.id,
      vaUserId: a.vaUserId,
      creatorUserId: a.creatorUserId,
    })),
    maxPerVa: VA_MAX_CREATORS,
  });
}

const assignSchema = z.object({
  vaUserId: z.string().min(1),
  creatorUserId: z.string().min(1),
});

const unassignSchema = z.object({
  creatorUserId: z.string().min(1),
});

class AssignError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

/** POST — assign a creator to a VA (admin, platform-wide). */
export async function POST(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = assignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }
  const { vaUserId, creatorUserId } = parsed.data;

  try {
    await prisma.$transaction(
      async (tx) => {
        // (J9-d) Lifecycle lock FIRST — the SAME per-creator key the ultra
        // brand-reassign and account-delete txs take first. The platform-org
        // auto-attach below upserts a BrandMembership and (when null) stamps
        // User.brandId; without this lock that membership/brandId write can
        // interleave with a concurrent reassign or delete of the same creator and
        // leave a stale cross-org membership (the J8-1 class). This path takes NO
        // va-slot/pay-cycle advisory lock, so this is the only advisory lock in the
        // tx (one-advisory-lock-per-tx invariant preserved).
        await acquireCreatorLifecycleLock(tx, creatorUserId);

        const [vaSeat, creator] = await Promise.all([
          // The VA's OLDEST seat resolves their org (matches resolveVaCreatorIds
          // in lib/va/auth.ts); we need its brandId to tell a platform seat from
          // a legacy brand-org seat.
          tx.brandTeamMember.findFirst({
            where: { userId: vaUserId, role: VA_ROLE },
            select: { id: true, brandId: true },
            orderBy: { invitedAt: "asc" },
          }),
          tx.user.findUnique({
            where: { id: creatorUserId },
            select: {
              id: true,
              role: true,
              brandId: true,
              ...EFFECTIVE_PLAN_SELECT,
            },
          }),
        ]);
        if (!vaSeat) throw new AssignError(404, "VA not found");
        if (
          !creator ||
          creator.role !== "CREATOR" ||
          !isManagedEntitledCreator(creator)
        ) {
          throw new AssignError(404, "Eligible creator not found");
        }

        // (S6 / platform) ORG MATCH. requireVa (lib/va/auth.ts) scopes a VA's
        // creators by BOTH assignment AND org membership, and dispatch mints
        // warmup/edit tasks per that org — so the VA seat's org and the creator's
        // org MUST agree or the work is invisible.
        //
        // Ultra staff seats live under the Ripple PLATFORM org, and a creator a
        // platform VA manages belongs to Ripple too. So when the VA seat IS the
        // platform org we ATTACH the creator to it as part of this assignment —
        // covering both a creator with no org yet AND healing a missing
        // membership when they are already on the platform org. A LEGACY
        // brand-org VA seat keeps the strict pre-set-org rule (no auto-attach).
        const seatIsPlatform = await isPlatformOrgId(tx, vaSeat.brandId);

        // The platform-org attach to commit in THIS tx — but ONLY after every
        // rejection below (capacity, shift, phase) has had its chance to fire, so
        // a rejected assignment never leaves a membership/brandId side effect
        // behind (the #753 lesson). null → no auto-attach (legacy path).
        let autoAttach: { orgId: string; setCreatorBrandId: boolean } | null =
          null;

        if (seatIsPlatform) {
          // vaSeat.brandId IS the platform org id (the seat lives under it).
          const platformOrgId = vaSeat.brandId!;
          if (creator.brandId && creator.brandId !== platformOrgId) {
            // The creator is committed to a DIFFERENT org — never steal them.
            throw new AssignError(
              409,
              "That VA belongs to a different organization than this creator.",
            );
          }
          autoAttach = {
            orgId: platformOrgId,
            // Stamp User.brandId only when currently null — never overwrite.
            setCreatorBrandId: creator.brandId === null,
          };
        } else {
          // LEGACY brand-org VA seat — behavior UNCHANGED (both original 409s).
          if (!creator.brandId) {
            throw new AssignError(
              409,
              "This creator has no organization yet. Set the creator's brand before assigning a VA.",
            );
          }
          const orgVaSeat = await tx.brandTeamMember.findFirst({
            where: { userId: vaUserId, role: VA_ROLE, brandId: creator.brandId },
            select: { id: true },
          });
          if (!orgVaSeat) {
            throw new AssignError(
              409,
              "That VA belongs to a different organization than this creator.",
            );
          }
        }

        const existingForCreator = await tx.vaAssignment.findUnique({
          where: { creatorUserId },
          select: { id: true, vaUserId: true },
        });
        // Idempotent no-op: already this exact VA.
        if (existingForCreator && existingForCreator.vaUserId === vaUserId) {
          return;
        }
        // (S7) REASSIGN when a DIFFERENT VA currently holds the creator: the
        // capacity/profile guards below apply to the NEW VA, then we move the
        // assignment in ONE tx (see the update below). The creator is still on
        // the old VA at this point, so the target VA's count/roster correctly
        // EXCLUDES them.
        const isReassign = Boolean(existingForCreator);

        // Load the VA's profile — including their CONFIGURABLE creator cap
        // (maxCreators) — INSIDE this Serializable tx, so the cap compared
        // against the in-tx count below is the VA's own value and a concurrent
        // assignment can't push past it. `resolveVaMaxCreators(null)` falls back
        // to the default VA_MAX_CREATORS when the VA has no profile row (that
        // case is then rejected by the shift precondition just after).
        const vaProfile = await tx.vaProfile.findUnique({
          where: { vaUserId },
          select: { id: true, maxCreators: true },
        });
        const cap = resolveVaMaxCreators(vaProfile);

        const count = await tx.vaAssignment.count({ where: { vaUserId } });
        if (count >= cap) {
          throw new AssignError(
            409,
            `A VA can manage at most ${cap} creators`,
          );
        }

        // A VA with NO VaProfile row cannot be assigned: dispatch
        // (loadUltraScheduleContext) THROWS on the missing row and holds EVERY
        // post for that VA, so the mutating guard must not accept what dispatch
        // rejects (do NOT auto-create a default shift — that resurrects the
        // silent-wrong-hours bug Inc-3 made dispatch throw on).
        if (!vaProfile) {
          throw new AssignError(
            409,
            "Set this VA's shift (VaProfile) before assigning creators.",
          );
        }

        // Capacity/phase guard: would the VA's shift still absorb the warmup
        // load once this creator's brand campaigns join the roster? Reject an
        // over-capacity or phase-infeasible result (do NOT reimplement the math
        // — the shared Inc-1 capacityGuard decides). `requireProfile` re-asserts
        // the real shift so it never falls back to default hours. Runs inside
        // this Serializable tx so the roster it reads matches what we commit.
        const report = await checkVaCapacity(
          vaUserId,
          { extraCreatorIds: [creatorUserId], requireProfile: true },
          tx,
        );
        if (!report.ok) {
          throw new AssignError(409, capacityRejectionMessage(report));
        }

        // Platform-org auto-attach — committed HERE, AFTER every rejection above
        // has passed, so a rejected assignment never strands a membership or a
        // creator.brandId write (#753). The membership upsert is idempotent, so
        // it heals a missing platform membership without duplicating a row.
        if (autoAttach) {
          await tx.brandMembership.upsert({
            where: {
              brandId_creatorId: {
                brandId: autoAttach.orgId,
                creatorId: creatorUserId,
              },
            },
            create: { brandId: autoAttach.orgId, creatorId: creatorUserId },
            update: {},
          });
          if (autoAttach.setCreatorBrandId) {
            await tx.user.update({
              where: { id: creatorUserId },
              data: { brandId: autoAttach.orgId },
            });
          }
        }

        if (isReassign) {
          // Move the (unique) assignment to the new VA.
          //
          // TOMBSTONE (2026-08-08): a `transferOrCancelVaWarmup` call used to
          // follow this update, moving the creator's actionable per-post
          // `VaWarmupTask` rows (whose `vaUserId` was denormalized at mint) and
          // clearing the daily `WarmupTask` rows whose
          // `@@unique([connectedAccountId, day])` would otherwise block a re-mint
          // for the new VA. The in-app warmup product was deleted, so a reassign
          // now strands nothing.
          await tx.vaAssignment.update({
            where: { creatorUserId },
            data: { vaUserId },
          });
        } else {
          await tx.vaAssignment.create({ data: { vaUserId, creatorUserId } });
        }
      },
      // (J10-3) Serializable + an explicit tx budget. The tx's FIRST statement is
      // the creator-lifecycle advisory lock, which can BLOCK behind a concurrent
      // account-delete of the same creator holding the SAME key up to its 60s
      // budget (lib/user-delete.ts). On Prisma's default 5s interactive timeout
      // that wait dies P2028 — caught below and mapped to a 409 by the catch-all,
      // so the assignment 409s spuriously instead of succeeding once the lock
      // clears. Match the delete's window so it can wait the lock out and commit;
      // a genuine overrun still maps to a retryable 409.
      //
      // (J11-F2) ACCEPTED POLICY — waiter budget == holder budget (both 60s). A
      // near-maximal wait on the advisory lock is INTENTIONALLY allowed to exhaust
      // the budget and return a retryable 409 (the catch-all below) rather than
      // enlarging the budget to leave teardown headroom: a 60s request already
      // brushes platform request limits, so we do NOT grow it. The admin re-issues.
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 60_000,
        maxWait: 10_000,
      },
    );
  } catch (e) {
    if (e instanceof AssignError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    return NextResponse.json(
      { error: "That assignment changed, please try again" },
      { status: 409 },
    );
  }

  return NextResponse.json({ ok: true });
}

/** DELETE — unassign a creator from their VA. */
export async function DELETE(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = unassignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }
  const { creatorUserId } = parsed.data;

  const assignment = await prisma.vaAssignment.findUnique({
    where: { creatorUserId },
    select: { id: true },
  });
  if (!assignment) {
    return NextResponse.json({ error: "Assignment not found" }, { status: 404 });
  }

  // (S7 UNASSIGN) Delete the assignment. (TOMBSTONE 2026-08-08: this used to
  // also cancel the creator's stranded per-post `VaWarmupTask` / daily
  // `WarmupTask` rows in the SAME tx — the in-app warmup product is gone.)
  //
  // (Q17) AND backfill the creator's legacy drive-watch folders in the SAME tx.
  // This used to hang off the ULTRA plan write (app/api/admin/route.ts's
  // `demotedFromUltra`), because the plan was what gated the worker's READY-only
  // import hold. Membership gates it now (lib/drive/va-working-hours.ts
  // `isVaManagedDriveOwner`), so THIS is the moment the hold is released — and
  // an un-backfilled `folderId` still pointing at the RAW inbox would let the
  // poller auto-import and PUBLISH unedited raw footage on the next tick. The
  // delete and the backfill MUST be atomic: a creator must never be left
  // off-roster with unremediated folders.
  await prisma.$transaction(async (tx) => {
    await tx.vaAssignment.delete({ where: { id: assignment.id } });
    await demoteUltraDriveFolders(tx, creatorUserId);
  });
  return NextResponse.json({ ok: true });
}

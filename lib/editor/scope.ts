/**
 * lib/editor/scope.ts — EDITOR MARKETPLACE SCOPE (owner spec Q15).
 *
 * ═══ THE PROBLEM THIS MODULE EXISTS TO SOLVE ═══════════════════════════════
 * Q15: "Editors on their side should be able to join the brand but also just
 * edit in general for all creators on Ripple. It should be an option for them."
 *
 * The pool that already existed could not express that, for two INDEPENDENT
 * reasons that together are fatal:
 *
 *   1. All three EditTask compare-and-set statements are `brandId`-scoped
 *      (lib/editor/pool.ts accept, lib/editor/pool-submit.ts submit,
 *      lib/editor/pool-queue.ts read).
 *   2. `lib/team/provision.ts` REFUSES a VA/EDITOR/HEAD_EDITOR a confined staff
 *      seat in a second org, because /va and /editor resolve a single OLDEST
 *      seat and a second one would silently bury that org's work.
 *
 * So you cannot reach "all Ripple creators" by seating one editor in every org
 * — the seat rule refuses the second seat. A per-brand pool is therefore
 * incapable of being a marketplace, full stop.
 *
 * ═══ THE MODEL: SCOPE IS A SEPARATE DIMENSION FROM ORG SEAT MEMBERSHIP ═════
 * Reach lives on the EDITOR (`EditorProfile.globalScope`), never on org
 * membership. A GLOBAL editor is seated in the RIPPLE PLATFORM ORG — the
 * `isPlatformOrgId` grain that lib/editor/assignments.ts already special-cases
 * for exactly this "Ultra creators belong to Ripple" purpose. Consequences:
 *
 *   - a global editor holds EXACTLY ONE staff seat, so `provision.ts`'s
 *     one-org rule is satisfied, not bypassed and not weakened;
 *   - `requireEditor()` keeps resolving one acting org, unchanged;
 *   - a global editor is NEVER modelled as "a member of every org", so no
 *     org-membership read anywhere else in the app starts returning them.
 *
 * Three configurations, all expressible:
 *   BRAND  — a seat in a brand org, `globalScope = false`. Today's behaviour.
 *   GLOBAL — `globalScope = true`. May claim from ANY Ripple creator.
 *   BOTH   — a BRAND seat plus `globalScope = true`: their acting org stays
 *            their brand AND they additionally see every global request.
 *
 * ⚠️ SINCE 2026-08-11, GLOBAL IS THE FLOOR AND NOT THE UPGRADE. Owner: *"All the
 * editors on the platform should be already included in general for Ripple…
 * Don't limit them."* `globalScope` now defaults TRUE, so BRAND-only is a
 * deliberate admin downgrade and BOTH is the ordinary shape of an editor who
 * joins an org. The three configurations above are unchanged; only which one you
 * land in by default has.
 *
 * ═══ WHAT THIS MODULE DELIBERATELY DOES NOT DO ═════════════════════════════
 * It does not GRANT editor status, and it does not APPROVE anybody. Both live in
 * lib/editor/provisioning.ts (approval behind an admin actor), and
 * `lib/editor/__tests__/admin-only-provisioning.test.ts` asserts that no other
 * path in app/ or worker/ writes EditorProfile. What this module does is REFUSE
 * un-approved editors: `scope.approved` is checked alongside `active`, so a
 * self-serve applicant waiting on the owner reaches nothing.
 *
 * lib-only + WORKER-SAFE: Prisma only. No next/*, no next-auth. The abandon
 * sweep runs in the Railway worker and needs the same scope predicates.
 */
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";

/** A Prisma client OR an interactive-transaction client. */
type PrismaOrTx = typeof prisma | Prisma.TransactionClient;

/**
 * An editor's resolved marketplace reach.
 *
 * `actingBrandId` is the org from their (single) staff seat — the same value
 * `requireEditor()` resolves. `globalScope` is the extra dimension.
 */
export interface EditorScope {
  readonly userId: string;
  /** The editor's acting org (their one confined staff seat). */
  readonly actingBrandId: string | null;
  /** TRUE ⇒ may claim an EditRequest from ANY Ripple creator. */
  readonly globalScope: boolean;
  /** FALSE ⇒ provisioned but switched off; may claim nothing. */
  readonly active: boolean;
  /**
   * FALSE ⇒ applied via self-serve signup, still waiting on the owner's manual
   * approval. May claim nothing.
   *
   * ⚠️ NOT THE SAME AS `!active`, and the difference is the point (owner,
   * 2026-08-11: *"they can sign up and then I manually approve them"*).
   * `active: false` is a REVOCATION of someone who was let in;
   * `approved: false` is someone who never was. Both refuse work, but the
   * product must never show one the other's message.
   */
  readonly approved: boolean;
}

/**
 * An editor with NO `EditorProfile` row at all.
 *
 * FAIL-CLOSED and deliberately NOT "brand-scoped by default": marketplace
 * participation requires a profile, so an editor who has a team seat but never
 * applied (or was never provisioned) can claim NOTHING here. Their pre-existing
 * per-creator EditorAssignment workflow is untouched — this module only governs
 * the new EditRequest marketplace.
 */
export const UNPROVISIONED_EDITOR_SCOPE: Omit<EditorScope, "userId" | "actingBrandId"> =
  Object.freeze({ globalScope: false, active: false, approved: false });

/**
 * Resolve one editor's marketplace scope.
 *
 * `actingBrandId` is passed in (the caller already has it from
 * `requireEditor()`) rather than re-derived, so this module never duplicates the
 * oldest-seat resolution rule that lives in lib/editor/auth.ts.
 */
export async function resolveEditorScope(
  userId: string,
  actingBrandId: string | null,
  client: PrismaOrTx = prisma,
): Promise<EditorScope> {
  const profile = await client.editorProfile.findUnique({
    where: { userId },
    select: { globalScope: true, active: true, approvedAt: true },
  });
  if (!profile) {
    return { userId, actingBrandId, ...UNPROVISIONED_EDITOR_SCOPE };
  }
  return {
    userId,
    actingBrandId,
    globalScope: profile.globalScope,
    active: profile.active,
    approved: profile.approvedAt !== null,
  };
}

/**
 * THE POOL-VISIBILITY PREDICATE — the generalisation of the old hard-coded
 * `brandId` filter, and the single source of truth shared by the pool READ and
 * the claim CAS so the two can never drift (the same "one predicate, two
 * callers" discipline `openPoolRowWhere` uses on the EditTask side).
 *
 * Returns `null` when the editor may claim NOTHING — an inactive/unprovisioned
 * editor, or a brand-scoped editor with no acting org. A null MUST be treated by
 * the caller as an empty result set, never as an unfiltered query: that
 * distinction is exactly how a scope bug becomes "every editor sees everything".
 *
 * ─── WHY THE SCOPE TERM GOES *INSIDE* THE CAS `where` ──────────────────────
 * `acceptEditTask` folds `brandId` into the same `updateMany` predicate as the
 * status check so a cross-org claim matches 0 rows and cannot leak existence.
 * This preserves that property: a brand-scoped editor's claim of a global
 * request matches 0 rows in ONE statement, with no separate read-then-check
 * window for a race to slip through.
 */
export function editRequestScopeWhere(
  scope: EditorScope,
): Prisma.EditRequestWhereInput | null {
  if (!scope.active) return null;
  // Applied but not yet approved by the owner. Same null as an inactive editor
  // — a pending applicant reaches NOTHING — but it is checked separately so the
  // two states can never be collapsed by a later edit to `active`.
  if (!scope.approved) return null;

  // GLOBAL: every request is in reach, regardless of the creator's org. This is
  // the whole point of the dimension — no brandId term at all.
  if (scope.globalScope) return {};

  // BRAND-scoped: only this org's requests. A brand editor with no acting org
  // can reach nothing (fail-closed) rather than matching `brandId: null`, which
  // would hand them every own-content request on the platform.
  if (!scope.actingBrandId) return null;
  return { brandId: scope.actingBrandId };
}

/**
 * Every editor who should be notified that a new request is available — the
 * Q12.4 fan-out ("The video is sent to all the editors").
 *
 * Two disjoint populations, unioned and de-duplicated:
 *   - GLOBAL editors (active, `globalScope`), regardless of the request's org;
 *   - the request org's BRAND editor seats, when the request has an org.
 *
 * A brand editor is included only if they also hold an ACTIVE EditorProfile:
 * marketplace participation is an admin grant, so a legacy per-creator editor
 * who was never provisioned is not spammed with marketplace requests.
 *
 * ⚠️ BOUNDED AT THE QUERY, not only at the caller. The fan-out in
 * `lib/editor/notifications.ts` caps how many editors it WRITES to
 * (`EDITOR_FANOUT_MAX_RECIPIENTS`), but that cap is applied to this function's
 * RESULT — so without a `take` here the DB read itself stayed unbounded and
 * every new request loaded the entire editor population into memory before
 * throwing most of it away. Two editors exist in production today, so this is
 * headroom rather than a live incident; it is bounded here because the read is
 * on the critical path of a CHARGED creator request, and "small table today"
 * is the assumption that stops being true silently.
 *
 * The `+ 1` is deliberate: it lets the caller SEE that more editors existed
 * than it will notify (it reports `truncated`) instead of a full page reading
 * as a complete population.
 *
 * ⚠️ This bounds each of the TWO reads, so the union is bounded at 2N, not N.
 * That is intentional and sufficient — the point is a ceiling, not an exact
 * page — but do not read this as "at most N rows are loaded".
 *
 * `lib/editor/notifications.ts` derives its write cap FROM this constant
 * (`EDITOR_FANOUT_MAX_RECIPIENTS = EDITOR_SCOPE_FANOUT_READ_LIMIT - 1`) rather
 * than declaring its own 200. The dependency runs that way because
 * notifications already imports this module and the reverse would be circular
 * — and because two independent literals that must stay one apart is precisely
 * how a "bounded" read quietly stops covering the cap it exists to serve.
 */
export const EDITOR_SCOPE_FANOUT_READ_LIMIT = 201;

export async function editorsInScopeForRequest(
  brandId: string | null,
  client: PrismaOrTx = prisma,
): Promise<string[]> {
  const [globals, brandSeats] = await Promise.all([
    client.editorProfile.findMany({
      // `approvedAt: { not: null }` is what keeps a pending applicant out of the
      // digest. Emailing them "3 new jobs waiting" while `editRequestScopeWhere`
      // refuses every one of them would be the cruellest possible bug.
      where: { globalScope: true, active: true, approvedAt: { not: null } },
      select: { userId: true },
      take: EDITOR_SCOPE_FANOUT_READ_LIMIT,
    }),
    brandId
      ? client.brandTeamMember.findMany({
          where: {
            brandId,
            role: { in: [...EDITOR_STAFF_ROLES] },
            user: {
              editorProfile: { active: true, approvedAt: { not: null } },
            },
          },
          select: { userId: true },
          take: EDITOR_SCOPE_FANOUT_READ_LIMIT,
        })
      : Promise.resolve([] as { userId: string }[]),
  ]);

  const ids = new Set<string>();
  for (const g of globals) ids.add(g.userId);
  for (const b of brandSeats) ids.add(b.userId);
  return [...ids];
}

/**
 * Re-declared locally rather than imported from lib/editor/session.ts, which
 * pulls the NextAuth session types — this module must stay worker-importable.
 * Kept in lockstep by lib/editor/__tests__/scope.test.ts.
 */
const EDITOR_STAFF_ROLES = ["EDITOR", "HEAD_EDITOR"] as const;

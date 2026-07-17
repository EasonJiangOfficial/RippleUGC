/**
 * J5-1 [codex #3] — the OVER-SUBSCRIPTION invariant that the ultra brand-reassign
 * forced-decline closes, proven at the SEMANTIC-MODEL level.
 *
 * SIM-VS-LIVE NOTE (deliberate, logged as a CONCERN): the repo has NO live-DB
 * test harness (vitest mocks Prisma; CI has no Postgres), so — exactly like
 * lock-order.test.ts's countAcceptedApplications assertions and the migration
 * adversarial guards — the raw `countAcceptedApplications` SQL cannot be executed
 * here. Instead this test re-implements its EXACT documented predicate in JS
 * (INNER JOIN BrandMembership on (brandId=communityId, creatorId=applicantId) +
 * status='ACCEPTED') and drives the full reassign→accept-replacement→rejoin
 * sequence through it. It proves the reasoning; it does NOT prove Postgres' JOIN
 * or lock behavior. lock-order.test.ts already pins that the real query issues
 * this exact JOIN + ACCEPTED filter, so together they cover shape + semantics.
 */
import { describe, it, expect } from "vitest";

interface App {
  opportunityId: string;
  communityId: string;
  applicantId: string | null;
  status: "PENDING" | "ACCEPTED" | "DECLINED";
}
interface Membership {
  brandId: string;
  creatorId: string;
}

/**
 * Faithful JS model of `countAcceptedApplications` (lib/.../lock-order.ts): a slot
 * is consumed ONLY by an ACCEPTED application whose applicant is STILL a live
 * member of the community. A null applicantId (tombstone) or a removed member
 * (no BrandMembership row) is excluded by the INNER JOIN.
 */
function countAcceptedApplications(
  apps: App[],
  memberships: Membership[],
  opportunityId: string,
): number {
  return apps.filter(
    (a) =>
      a.opportunityId === opportunityId &&
      a.status === "ACCEPTED" &&
      a.applicantId !== null &&
      memberships.some(
        (m) => m.brandId === a.communityId && m.creatorId === a.applicantId,
      ),
  ).length;
}

const OPP = "opp-1";
const COMM = "comm-1";
const M = "creator-M";
const N = "creator-N";
// Additional communities/opportunities for the J7 multi-community + in-window cases.
const COMM_B = "comm-2";
const OPP_B = "opp-2";
const COMM_C = "comm-3";
const OPP_C = "opp-3";

describe("J5-1 over-subscription — reassign → replacement accept → rejoin (slots=1)", () => {
  it("WITHOUT the forced-decline: M's ACCEPTED row resurrects on rejoin → slots=1 over-subscribes to 2 (the BUG)", () => {
    // M accepted into the single slot, live member.
    const apps: App[] = [
      { opportunityId: OPP, communityId: COMM, applicantId: M, status: "ACCEPTED" },
    ];
    let memberships: Membership[] = [{ brandId: COMM, creatorId: M }];
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(1);

    // Ultra brand-reassign M away — PRE-FIX: membership removed, app left ACCEPTED.
    memberships = memberships.filter((m) => m.creatorId !== M);
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(0); // slot looks free

    // Leader accepts replacement N into the "freed" slot.
    apps.push({ opportunityId: OPP, communityId: COMM, applicantId: N, status: "ACCEPTED" });
    memberships.push({ brandId: COMM, creatorId: N });
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(1);

    // M rejoins via join-campaign (BrandMembership re-created). M's OLD ACCEPTED
    // row (never declined) re-satisfies the live-membership JOIN → 2 for slots=1.
    memberships.push({ brandId: COMM, creatorId: M });
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(2); // OVER-SUBSCRIBED
  });

  it("WITH the forced-decline: M's row is DECLINED on reassign → rejoin cannot resurrect it; count stays 1 (a 2nd live ACCEPTED is impossible)", () => {
    const apps: App[] = [
      { opportunityId: OPP, communityId: COMM, applicantId: M, status: "ACCEPTED" },
    ];
    let memberships: Membership[] = [{ brandId: COMM, creatorId: M }];
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(1);

    // Ultra brand-reassign M away — WITH FIX: forceDeclineMemberApplications flips
    // M's row to DECLINED IN THE SAME TX, then the membership is removed.
    apps[0].status = "DECLINED";
    memberships = memberships.filter((m) => m.creatorId !== M);
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(0);

    // Leader accepts replacement N.
    apps.push({ opportunityId: OPP, communityId: COMM, applicantId: N, status: "ACCEPTED" });
    memberships.push({ brandId: COMM, creatorId: N });
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(1);

    // M rejoins — membership re-created — but M's row is DECLINED, not ACCEPTED,
    // so the ACCEPTED filter excludes it forever. No resurrection.
    memberships.push({ brandId: COMM, creatorId: M });
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(1); // still 1 — safe
  });

  it("a tombstone (null applicantId, account deletion) is also excluded — the JOIN needs a live member", () => {
    const apps: App[] = [
      { opportunityId: OPP, communityId: COMM, applicantId: null, status: "ACCEPTED" },
    ];
    const memberships: Membership[] = [];
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(0);
  });
});

/**
 * J6 [codex re-gate] — the RESIDUAL over-subscription the J5-1 forced-decline
 * still left: its app scan was scoped to communities with a PENDING/ACCEPTED app
 * AT SCAN TIME, but the reassign's deleteMany removes EVERY community membership.
 * In the scan→delete window a concurrent leader accept can flip an app to
 * ACCEPTED in a community that was NOT in the scan-time-open set (a
 * DECLINED→ACCEPTED re-accept, or a fresh apply+accept on the still-live
 * membership). That app is never declined → stale ACCEPTED survives the
 * membership delete → resurrects on rejoin.
 *
 * The J6 fix locks EVERY departing community membership FOR UPDATE up front (the
 * whole delete set, not just the scan-time-open subset) BEFORE scanning, so the
 * concurrent accept serializes behind the reassign and every departing
 * community's app is scanned + declined under the lock. Modeled here at the same
 * semantic level as the J5-1 cases above (the LOCKING that serializes the accept
 * is pinned separately by the route's lock-order tests; this proves the END-STATE
 * invariant the locks protect).
 */
describe("J6 residual — concurrent accept in a scan-time-CLOSED community (slots=1)", () => {
  it("PRE-FIX (app-scoped scan): app DECLINED at scan → concurrent accept flips it ACCEPTED before the membership delete → the reassign never declines it → stale ACCEPTED resurrects on rejoin → over-subscribes to 2", () => {
    // At the reassign's scan, M's app in COMM is DECLINED — so an APP-scoped scan
    // ("communities where the creator has a PENDING/ACCEPTED app") does NOT
    // include COMM, and COMM's membership is left UNLOCKED.
    const apps: App[] = [
      { opportunityId: OPP, communityId: COMM, applicantId: M, status: "DECLINED" },
    ];
    let memberships: Membership[] = [{ brandId: COMM, creatorId: M }];

    // A concurrent leader RE-ACCEPTS M (DECLINED→ACCEPTED) — allowed while the
    // membership is still live and unlocked by the app-scoped reassign.
    apps[0].status = "ACCEPTED";

    // The reassign proceeds to delete EVERY membership but, having skipped COMM
    // in its app-scoped scan, never declines M's now-ACCEPTED app.
    memberships = memberships.filter((m) => m.creatorId !== M);
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(0); // slot looks free; stale ACCEPTED lingers

    // Replacement N is accepted into the apparently-free slot.
    apps.push({ opportunityId: OPP, communityId: COMM, applicantId: N, status: "ACCEPTED" });
    memberships.push({ brandId: COMM, creatorId: N });
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(1);

    // M rejoins (join-campaign re-creates the BrandMembership). M's stale ACCEPTED
    // row re-satisfies the live-membership JOIN → 2 for slots=1 (the J5-1 residual
    // BUG this round closes).
    memberships.push({ brandId: COMM, creatorId: M });
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(2); // OVER-SUBSCRIBED
  });

  it("POST-FIX (lock-all-first, membership-scoped scan): COMM's departing membership is LOCKED regardless of the app's scan-time status → the accept serializes, the reassign scans+declines COMM → M's app DECLINED → no resurrection, count stays 1", () => {
    // The fix locks COMM's membership because it is a DEPARTING membership (in the
    // delete set), NOT because it had an open app. The concurrent accept therefore
    // serializes behind the reassign; whether it committed just before (app
    // ACCEPTED) or is blocked, the reassign's scan runs under the lock and
    // force-declines COMM's app.
    const apps: App[] = [
      { opportunityId: OPP, communityId: COMM, applicantId: M, status: "ACCEPTED" },
    ];
    let memberships: Membership[] = [{ brandId: COMM, creatorId: M }];

    // Forced-decline under the lock (membership-scoped, covers COMM).
    apps[0].status = "DECLINED";
    memberships = memberships.filter((m) => m.creatorId !== M);
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(0);

    apps.push({ opportunityId: OPP, communityId: COMM, applicantId: N, status: "ACCEPTED" });
    memberships.push({ brandId: COMM, creatorId: N });
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(1);

    // M rejoins — but M's row is DECLINED, so the ACCEPTED filter excludes it
    // forever. No resurrection; slots=1 holds.
    memberships.push({ brandId: COMM, creatorId: M });
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(1); // safe
  });
});

/**
 * J7 [codex re-gate, ROUND 3 / the cap] — the READ-COMMITTED residual J6 still
 * left. J6 resolved the departing-membership set with a PRE-LOCK findMany
 * SNAPSHOT and locked/scanned only that set, but the reassign's membership
 * `deleteMany` evaluates a LATER snapshot. A community BrandMembership CREATED
 * in-window by a concurrent `join-campaign` upsert (its FK FOR KEY SHARE on
 * User(creator) is compatible with the reassign's FOR NO KEY UPDATE, so it is NOT
 * serialized behind the reassign) lands in the DELETE set but NOT the
 * locked/scanned set → its in-window ACCEPTED app is reaped WITHOUT being declined
 * → stale ACCEPTED → #3 over-subscription on rejoin.
 *
 * J7 restructures the route to DELETE-FIRST then APPLICANT-SCOPED decline (mirror
 * lib/remove-creator.ts): the membership deleteMany (the serialization point) runs
 * FIRST, then the decline scan reads ALL of the creator's remaining open apps
 * keyed on applicantId (NOT a pre-computed community set), so it catches every app
 * accepted before the delete — including one on an in-window-created membership.
 *
 * SIM-VS-LIVE NOTE (deliberate, logged as a CONCERN): these are SEMANTIC-MODEL
 * assertions — the repo has no live-DB harness (vitest mocks Prisma, CI has no
 * Postgres), so the real Postgres row locks / snapshot timing are NOT executed
 * here. `reassignJ6`/`reassignJ7` below model the SET behaviour the two orderings
 * produce (snapshot-scoped vs applicant-scoped-post-delete); the deleteMany's
 * exclusive-lock serialization vs a concurrent accept is pinned separately at the
 * source level by reassign-lock-order.source.test.ts + lock-order.test.ts.
 */

/**
 * Model of the J6 (pre-J7) reassign: the forced-decline is scoped to a PRE-DELETE
 * SNAPSHOT of departing communities; anything created after the snapshot escapes
 * the decline. The deleteMany then removes EVERY membership (later snapshot).
 */
function reassignJ6(
  apps: App[],
  memberships: Membership[],
  creatorId: string,
  preSnapshotCommunityIds: string[],
): { apps: App[]; memberships: Membership[] } {
  // Phase 2 (J6): decline ONLY the pre-snapshot departing communities' open apps.
  const declinedApps = apps.map((a) =>
    a.applicantId === creatorId &&
    preSnapshotCommunityIds.includes(a.communityId) &&
    (a.status === "PENDING" || a.status === "ACCEPTED")
      ? { ...a, status: "DECLINED" as const }
      : a,
  );
  // deleteMany (LATER snapshot): remove EVERY membership the creator holds.
  const remaining = memberships.filter((m) => m.creatorId !== creatorId);
  return { apps: declinedApps, memberships: remaining };
}

/**
 * Model of the J7 reassign: DELETE the departing memberships FIRST, THEN decline
 * ALL of the creator's remaining open apps APPLICANT-SCOPED (keyed on applicantId,
 * no pre-computed community set) — so an in-window-created community's app is
 * caught even though it was in no pre-scan set.
 */
function reassignJ7(
  apps: App[],
  memberships: Membership[],
  creatorId: string,
): { apps: App[]; memberships: Membership[] } {
  // (A) delete EVERY departing membership FIRST.
  const remaining = memberships.filter((m) => m.creatorId !== creatorId);
  // (B/C) applicant-scoped decline of ALL the creator's remaining open apps.
  const declinedApps = apps.map((a) =>
    a.applicantId === creatorId &&
    (a.status === "PENDING" || a.status === "ACCEPTED")
      ? { ...a, status: "DECLINED" as const }
      : a,
  );
  return { apps: declinedApps, memberships: remaining };
}

describe("J7 — DELETE-FIRST closes the in-window-created-membership residual (slots=1)", () => {
  it("PRE-J7 (pre-lock snapshot scan): an in-window join creates COMM_B membership + ACCEPTED app AFTER the departing-set resolve → J6 declines only the snapshot set (COMM_A), never COMM_B → B's ACCEPTED survives the delete → resurrects on rejoin → over-subscribes to 2 (the BUG)", () => {
    // At the reassign's findMany snapshot, M is a member of COMM_A only; COMM_B is
    // not yet in existence, so the pre-scan departing set is [COMM_A].
    const preSnapshot = [COMM];
    let apps: App[] = [];
    let memberships: Membership[] = [{ brandId: COMM, creatorId: M }];

    // IN-WINDOW: a concurrent join-campaign creates the COMM_B membership and a
    // leader accepts M into oppB (slots=1) — all AFTER the snapshot, BEFORE the
    // delete. COMM_B is in neither the pre-scan set nor J6's Phase-1 lock set.
    memberships.push({ brandId: COMM_B, creatorId: M });
    apps.push({ opportunityId: OPP_B, communityId: COMM_B, applicantId: M, status: "ACCEPTED" });

    // The J6 reassign: declines only the SNAPSHOT communities (COMM_A → no app),
    // then deletes EVERY membership.
    ({ apps, memberships } = reassignJ6(apps, memberships, M, preSnapshot));

    // COMM_B's app was NEVER declined — the residual this round closes.
    expect(apps.find((a) => a.communityId === COMM_B)?.status).toBe("ACCEPTED");
    expect(countAcceptedApplications(apps, memberships, OPP_B)).toBe(0); // slot looks free; stale ACCEPTED lingers

    // Replacement N accepted into the apparently-free slot.
    apps.push({ opportunityId: OPP_B, communityId: COMM_B, applicantId: N, status: "ACCEPTED" });
    memberships.push({ brandId: COMM_B, creatorId: N });
    expect(countAcceptedApplications(apps, memberships, OPP_B)).toBe(1);

    // M rejoins COMM_B (join-campaign re-creates the BrandMembership). M's stale
    // ACCEPTED row re-satisfies the live-membership JOIN → 2 for slots=1.
    memberships.push({ brandId: COMM_B, creatorId: M });
    expect(countAcceptedApplications(apps, memberships, OPP_B)).toBe(2); // OVER-SUBSCRIBED (pre-J7 BUG)
  });

  it("POST-J7 (delete-first + applicant-scoped decline): the post-delete scan is keyed on applicantId, so it catches COMM_B's ACCEPTED app even though B was in no pre-scan set → DECLINED → no resurrection; count stays 1", () => {
    let apps: App[] = [];
    let memberships: Membership[] = [{ brandId: COMM, creatorId: M }];

    // Same in-window join + accept into COMM_B.
    memberships.push({ brandId: COMM_B, creatorId: M });
    apps.push({ opportunityId: OPP_B, communityId: COMM_B, applicantId: M, status: "ACCEPTED" });

    // The J7 reassign: delete every membership FIRST, then decline ALL of M's open
    // apps by applicantId (no pre-computed community set).
    ({ apps, memberships } = reassignJ7(apps, memberships, M));

    // COMM_B's app IS declined — the applicant-scoped post-delete scan caught it.
    expect(apps.find((a) => a.communityId === COMM_B)?.status).toBe("DECLINED");
    expect(countAcceptedApplications(apps, memberships, OPP_B)).toBe(0);

    apps.push({ opportunityId: OPP_B, communityId: COMM_B, applicantId: N, status: "ACCEPTED" });
    memberships.push({ brandId: COMM_B, creatorId: N });
    expect(countAcceptedApplications(apps, memberships, OPP_B)).toBe(1);

    // M rejoins — but M's row is DECLINED, excluded by the ACCEPTED filter forever.
    memberships.push({ brandId: COMM_B, creatorId: M });
    expect(countAcceptedApplications(apps, memberships, OPP_B)).toBe(1); // safe
  });

  it("J5-1 STILL CLOSED under delete-first: the basic reassign-away of a live ACCEPTED member, driven THROUGH reassignJ7, leaves the app DECLINED so a replacement + rejoin never over-subscribes", () => {
    let apps: App[] = [
      { opportunityId: OPP, communityId: COMM, applicantId: M, status: "ACCEPTED" },
    ];
    let memberships: Membership[] = [{ brandId: COMM, creatorId: M }];
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(1);

    ({ apps, memberships } = reassignJ7(apps, memberships, M));
    expect(apps[0].status).toBe("DECLINED");
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(0);

    apps.push({ opportunityId: OPP, communityId: COMM, applicantId: N, status: "ACCEPTED" });
    memberships.push({ brandId: COMM, creatorId: N });
    memberships.push({ brandId: COMM, creatorId: M }); // M rejoins
    expect(countAcceptedApplications(apps, memberships, OPP)).toBe(1); // safe — no resurrection
  });
});

describe("J7 — applicant-scoped decline covers EVERY departing community (incl. ones absent from any pre-scan)", () => {
  it("M holds an ACCEPTED app in COMM_A, COMM_B and COMM_C but only COMM_A was in the pre-scan: PRE-J7 leaves B and C ACCEPTED (residual); POST-J7 declines all three and leaves M in zero communities", () => {
    const baseApps = (): App[] => [
      { opportunityId: OPP, communityId: COMM, applicantId: M, status: "ACCEPTED" },
      { opportunityId: OPP_B, communityId: COMM_B, applicantId: M, status: "ACCEPTED" },
      { opportunityId: OPP_C, communityId: COMM_C, applicantId: M, status: "ACCEPTED" },
    ];
    const baseMemberships = (): Membership[] => [
      { brandId: COMM, creatorId: M },
      { brandId: COMM_B, creatorId: M },
      { brandId: COMM_C, creatorId: M },
    ];

    // PRE-J7: only COMM_A is in the snapshot → B and C escape the decline.
    const j6 = reassignJ6(baseApps(), baseMemberships(), M, [COMM]);
    expect(j6.apps.find((a) => a.communityId === COMM)?.status).toBe("DECLINED");
    expect(j6.apps.find((a) => a.communityId === COMM_B)?.status).toBe("ACCEPTED"); // residual
    expect(j6.apps.find((a) => a.communityId === COMM_C)?.status).toBe("ACCEPTED"); // residual

    // POST-J7: applicant-scoped → all three declined.
    const j7 = reassignJ7(baseApps(), baseMemberships(), M);
    expect(j7.apps.every((a) => a.status === "DECLINED")).toBe(true);
    // The "app in a community the creator STAYS in" case is VACUOUS: the new brand
    // is always orgType=BRAND (validated in the route), so every community
    // membership is deleted and M is left in zero communities.
    expect(j7.memberships.some((m) => m.creatorId === M)).toBe(false);
  });

  it("an already-DECLINED app is not re-touched, and ANOTHER creator's ACCEPTED app is never declined (scan is scoped to applicantId=M)", () => {
    const apps: App[] = [
      { opportunityId: OPP, communityId: COMM, applicantId: M, status: "DECLINED" },
      { opportunityId: OPP_B, communityId: COMM_B, applicantId: N, status: "ACCEPTED" },
    ];
    const memberships: Membership[] = [
      { brandId: COMM, creatorId: M },
      { brandId: COMM_B, creatorId: N },
    ];
    const j7 = reassignJ7(apps, memberships, M);
    // M's already-DECLINED app stays DECLINED (the real helper re-reads + skips).
    expect(j7.apps.find((a) => a.applicantId === M)?.status).toBe("DECLINED");
    // N's ACCEPTED app is untouched — cross-applicant isolation.
    expect(j7.apps.find((a) => a.applicantId === N)?.status).toBe("ACCEPTED");
    // Only M's membership is deleted; N stays a member.
    expect(j7.memberships).toEqual([{ brandId: COMM_B, creatorId: N }]);
  });
});

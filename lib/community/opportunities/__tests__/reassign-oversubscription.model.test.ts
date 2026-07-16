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

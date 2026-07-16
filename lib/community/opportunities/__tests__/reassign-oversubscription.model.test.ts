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

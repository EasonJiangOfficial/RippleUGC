/**
 * The member Opportunities APPLY GATE + compensation formatting (pure).
 *
 * `memberOppAction` is the single place the browse card and the detail modal
 * both ask "can this member apply?". Before the card collapse that predicate
 * was written inline in MemberOpportunityCard:
 *
 *   applyable = !opp.isMine && !opp.myApplication
 *               && opp.effectiveStatus === "OPEN" && !opp.full
 *
 * Moving it must not have widened it — a member must still be unable to reach
 * the application form for a full / closed / expired / own / already-applied
 * row (the server re-checks all of it under the row lock, but the UI half is
 * what stops a pointless 409). The first suite re-implements that ORIGINAL
 * predicate and asserts equivalence over the FULL cartesian product of every
 * state combination, so a widened gate cannot pass.
 *
 * The state sets are pinned to the exported unions by a compile-time
 * exhaustiveness assertion below: adding a new EffectiveStatus /
 * OpportunityStatus / ApplicationStatus without extending these arrays fails
 * `tsc`, so this can never silently stop covering a state.
 */
import { describe, it, expect } from "vitest";
import {
  COMPENSATION_UNSPECIFIED,
  fmtCompensation,
  memberOppAction,
  memberSlotsLabel,
  type ApplicationStatus,
  type EffectiveStatus,
  type MemberOpp,
  type OpportunityStatus,
} from "../opportunities-shared";

/** Compile-time: `Covered` must include every member of `Union`. */
type AssertCovers<Union, Covered extends Union> = [Exclude<Union, Covered>] extends [never]
  ? true
  : never;

const EFFECTIVE_STATUSES = ["OPEN", "PENDING", "CLOSED", "REJECTED", "EXPIRED"] as const;
const STATUSES = ["OPEN", "PENDING", "CLOSED", "REJECTED"] as const;
const APPLICATION_STATUSES = ["PENDING", "ACCEPTED", "DECLINED"] as const;

const _coversEffective: AssertCovers<EffectiveStatus, (typeof EFFECTIVE_STATUSES)[number]> = true;
const _coversStatus: AssertCovers<OpportunityStatus, (typeof STATUSES)[number]> = true;
const _coversApplication: AssertCovers<
  ApplicationStatus,
  (typeof APPLICATION_STATUSES)[number]
> = true;
void _coversEffective;
void _coversStatus;
void _coversApplication;

function opp(overrides: Partial<MemberOpp> = {}): MemberOpp {
  return {
    id: "opp-1",
    title: "Launch UGC batch",
    description: null,
    niches: [],
    videoType: null,
    bonuses: null,
    payRange: null,
    deadline: null,
    slots: null,
    externalLink: null,
    imageUrl: null,
    kind: "OPPORTUNITY",
    status: "OPEN",
    createdAt: "2026-07-16T00:00:00.000Z",
    isMine: false,
    effectiveStatus: "OPEN",
    full: false,
    myApplication: null,
    ...overrides,
  };
}

/** The predicate exactly as MemberOpportunityCard wrote it before the collapse. */
function originalApplyable(o: MemberOpp): boolean {
  return !o.isMine && !o.myApplication && o.effectiveStatus === "OPEN" && !o.full;
}

function everyState(): MemberOpp[] {
  const rows: MemberOpp[] = [];
  for (const isMine of [true, false]) {
    for (const myApplication of [null, ...APPLICATION_STATUSES.map((status) => ({ status }))]) {
      for (const effectiveStatus of EFFECTIVE_STATUSES) {
        for (const status of STATUSES) {
          for (const full of [true, false]) {
            rows.push(opp({ isMine, myApplication, effectiveStatus, status, full }));
          }
        }
      }
    }
  }
  return rows;
}

describe("memberOppAction — the apply gate is exactly the pre-collapse predicate", () => {
  const rows = everyState();

  it("covers every state combination (sanity: the matrix is not empty)", () => {
    expect(rows.length).toBe(2 * 4 * 5 * 4 * 2);
  });

  it("offers `apply` for EXACTLY the rows the original inline predicate allowed", () => {
    const widened = rows.filter(
      (o) => (memberOppAction(o).kind === "apply") !== originalApplyable(o),
    );
    expect(widened).toEqual([]);
  });

  it("never offers `apply` to a member who already applied", () => {
    for (const o of rows.filter((r) => r.myApplication !== null)) {
      expect(memberOppAction(o)).toEqual({
        kind: "applied",
        status: o.myApplication!.status,
      });
    }
  });

  it("never offers `apply` for a full row, an own row, or a non-OPEN effective status", () => {
    for (const o of rows.filter(
      (r) => r.full || r.isMine || r.effectiveStatus !== "OPEN",
    )) {
      expect(memberOppAction(o).kind).not.toBe("apply");
    }
  });
});

describe("memberOppAction — the blocked labels", () => {
  it("says Full before anything else when the row has no room", () => {
    expect(memberOppAction(opp({ full: true }))).toEqual({ kind: "blocked", label: "Full" });
  });

  it("distinguishes an expired row from a manually closed one", () => {
    expect(memberOppAction(opp({ effectiveStatus: "EXPIRED" }))).toEqual({
      kind: "blocked",
      label: "Expired",
    });
    expect(memberOppAction(opp({ effectiveStatus: "CLOSED", status: "CLOSED" }))).toEqual({
      kind: "blocked",
      label: "Closed",
    });
  });

  it("reports the member's own referral moderation state", () => {
    expect(
      memberOppAction(opp({ isMine: true, kind: "REFERRAL", status: "PENDING", effectiveStatus: "PENDING" })),
    ).toEqual({ kind: "blocked", label: "Pending approval" });
    expect(
      memberOppAction(opp({ isMine: true, kind: "REFERRAL", status: "REJECTED", effectiveStatus: "REJECTED" })),
    ).toEqual({ kind: "blocked", label: "Not approved" });
  });

  it("reads an approved own referral as the member's own post (it used to say 'Closed')", () => {
    expect(memberOppAction(opp({ isMine: true, kind: "REFERRAL" }))).toEqual({
      kind: "blocked",
      label: "Your post",
    });
  });
});

describe("fmtCompensation — payRange is the compensation field (free text, VarChar(120))", () => {
  it("returns null for a missing / blank pay range so the caller can say so", () => {
    expect(fmtCompensation(null)).toBeNull();
    expect(fmtCompensation(undefined)).toBeNull();
    expect(fmtCompensation("")).toBeNull();
    expect(fmtCompensation("   ")).toBeNull();
    expect(COMPENSATION_UNSPECIFIED).toBe("Compensation not specified");
  });

  it("money-formats a bare number and a bare numeric range", () => {
    expect(fmtCompensation("500")).toBe("$500");
    expect(fmtCompensation("50-150")).toBe("$50–$150");
    expect(fmtCompensation("50 – 150")).toBe("$50–$150");
    expect(fmtCompensation("1000 to 2500")).toBe("$1,000–$2,500");
    expect(fmtCompensation("1,000")).toBe("$1,000");
    expect(fmtCompensation("99.5")).toBe("$99.5");
  });

  it("passes free text through verbatim (never rewrites a poster's own copy)", () => {
    expect(fmtCompensation("$50–$150 / video")).toBe("$50–$150 / video");
    expect(fmtCompensation("€200 per deliverable")).toBe("€200 per deliverable");
    expect(fmtCompensation("TBD")).toBe("TBD");
    expect(fmtCompensation("Free product only")).toBe("Free product only");
  });

  it("trims and collapses ragged whitespace so a pasted value cannot wreck the card", () => {
    expect(fmtCompensation("  $50   –   $150   / video  ")).toBe("$50 – $150 / video");
  });
});

describe("memberSlotsLabel", () => {
  it("is null when the post has unlimited slots", () => {
    expect(memberSlotsLabel(null, false)).toBeNull();
    expect(memberSlotsLabel(null, true)).toBeNull();
  });

  it("says Full when the server derived `full`, else pluralises the count", () => {
    expect(memberSlotsLabel(3, true)).toBe("Full");
    expect(memberSlotsLabel(1, false)).toBe("1 slot");
    expect(memberSlotsLabel(3, false)).toBe("3 slots");
  });
});

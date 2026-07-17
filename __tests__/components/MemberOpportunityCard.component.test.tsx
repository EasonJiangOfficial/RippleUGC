// @vitest-environment jsdom
/**
 * MemberOpportunityCard — J5-2 [codex #4] defensive-read regression.
 *
 * The DB `niches` column was TEXT[] with a DEFAULT but NO NOT NULL (fixed in this
 * round), while the wire type `MemberOpp.niches` is a required `string[]`. If a
 * raw NULL ever reached the client (the latent drift), `opp.niches.length` threw
 * and blew up the whole browse grid render. The card now reads `(opp.niches ??
 * []).length`, so a null/undefined niches renders as "no tags" instead of
 * crashing. These are behavioral assertions (rendered DOM / no-throw), not
 * "returns 200".
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemberOpportunityCard } from "@/components/community/MemberOpportunityCard";
import type { MemberOpp } from "@/components/community/opportunities-shared";

// Keep the shared Button hermetic (no impersonation status fetch on mount).
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false, viewingName: null }),
}));

function makeOpp(overrides: Partial<MemberOpp> = {}): MemberOpp {
  return {
    id: "opp-1",
    title: "Launch UGC batch",
    description: "Short-form spec",
    niches: ["fitness", "beauty"],
    videoType: "TikTok",
    bonuses: null,
    payRange: "$100-200",
    deadline: null,
    slots: 3,
    externalLink: null,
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

describe("MemberOpportunityCard — niches defensive read (J5-2)", () => {
  it("renders each niche as a tag when niches is a populated array", () => {
    render(<MemberOpportunityCard opp={makeOpp()} onApply={() => {}} />);
    expect(screen.getByText("fitness")).toBeInTheDocument();
    expect(screen.getByText("beauty")).toBeInTheDocument();
  });

  it("does NOT throw and renders NO niche tags when niches is null/undefined (raw-DB drift) — FAILS on the pre-fix `opp.niches.length`", () => {
    // Simulate a NULL niches slipping through the wire despite the required type.
    const opp = makeOpp({ niches: undefined as unknown as string[] });
    expect(() =>
      render(<MemberOpportunityCard opp={opp} onApply={() => {}} />),
    ).not.toThrow();
    // The rest of the card still renders (the title survives).
    expect(screen.getByText("Launch UGC batch")).toBeInTheDocument();
    // No niche chips rendered.
    expect(screen.queryByText("fitness")).not.toBeInTheDocument();
  });

  it("renders NO niche tags for an explicitly empty array (no drift, just empty)", () => {
    render(<MemberOpportunityCard opp={makeOpp({ niches: [] })} onApply={() => {}} />);
    expect(screen.getByText("Launch UGC batch")).toBeInTheDocument();
    expect(screen.queryByText("fitness")).not.toBeInTheDocument();
  });
});

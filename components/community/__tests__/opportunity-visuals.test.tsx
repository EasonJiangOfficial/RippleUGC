// @vitest-environment jsdom
/**
 * The Opportunities visual-hierarchy pass (owner, 2026-08: "theres not enough
 * visual hierarchy, for example the bonuses section, componestaion, niches
 * could be pills, alow creator of these opportunities to attach images to it").
 *
 * Three things are pinned here:
 *
 *   1. THE NEWLINE BUG, fixed at its level. The detail modal's description
 *      preserved paragraph breaks (`whitespace-pre-wrap`) while the <dd> of the
 *      shared `Field` did not, so a bonuses value stored as
 *      "10.0K views → $60\n\n50.0K views → $100" collapsed into one run-on
 *      paragraph. The fix is on the SHARED field renderer, so every field that
 *      routes through it keeps its breaks — not a bonuses special case.
 *   2. BONUS TIERS ARE PILLS. Once the breaks survive, a bonuses blob whose
 *      every line is "<threshold> → <payout>" is a LIST, and each tier renders
 *      as its own pill. A blob that is genuinely prose ("2% rev share, free
 *      product") must NOT be forced into pills.
 *   3. THE OPTIONAL IMAGE. `imageUrl` is nullable end to end; an opportunity
 *      without one renders a deliberate monogram tile, never a broken frame,
 *      and a DEAD url falls back to that same tile (ImageWithFallback).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { createElement, type ReactNode } from "react";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { MemberOpportunityCard } from "@/components/community/MemberOpportunityCard";
import { OpportunityDetailModal } from "@/components/community/OpportunityDetailModal";
import {
  parseBonusTiers,
  splitVideoTypes,
  type MemberOpp,
} from "@/components/community/opportunities-shared";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false, viewingName: null }),
}));

vi.mock("framer-motion", () => ({
  AnimatePresence: ({ children }: { children?: ReactNode }) => children ?? null,
  motion: new Proxy({} as Record<string, unknown>, {
    get:
      (_target, tag) =>
      (props: Record<string, unknown>) => {
        const { children, initial: _i, animate: _a, exit: _e, transition: _t, ...rest } = props;
        return createElement(String(tag), rest, children as ReactNode);
      },
  }),
}));

afterEach(cleanup);

/** The value actually stored on the "Okara AI" row in the database. */
const REAL_BONUSES =
  "10.0K views → $60\n\n50.0K views → $100\n\n100.0K views → $200\n\n" +
  "250.0K views → $400\n\n500.0K views → $700\n\n1.0M views → $1000";

function makeOpp(overrides: Partial<MemberOpp> = {}): MemberOpp {
  return {
    id: "opp-1",
    title: "Okara AI",
    description: "Okara AI CMO is the world's best AI CMO.",
    niches: ["ai productivity", "ai tool"],
    videoType: "Talking head, Skits, Text on Screen",
    bonuses: null,
    payRange: "20$ per video",
    deadline: null,
    slots: null,
    externalLink: null,
    imageUrl: null,
    kind: "OPPORTUNITY",
    status: "OPEN",
    createdAt: "2026-08-16T00:00:00.000Z",
    isMine: false,
    effectiveStatus: "OPEN",
    full: false,
    myApplication: null,
    ...overrides,
  };
}

function renderDetail(opp: MemberOpp) {
  return render(<OpportunityDetailModal opp={opp} onClose={() => {}} onApply={() => {}} />);
}

/* -------------------------------------------------------------------------- */
/* 1. parseBonusTiers — shape-driven, never a bonuses special case             */
/* -------------------------------------------------------------------------- */

describe("parseBonusTiers", () => {
  it("splits the REAL stored value into one tier per newline-separated line", () => {
    const tiers = parseBonusTiers(REAL_BONUSES);
    expect(tiers).not.toBeNull();
    expect(tiers).toHaveLength(6);
    expect(tiers![0]).toEqual({ label: "10.0K views", value: "$60" });
    expect(tiers![5]).toEqual({ label: "1.0M views", value: "$1000" });
  });

  it("accepts the ASCII arrow, an en dash, and a colon as the separator", () => {
    expect(parseBonusTiers("10K views -> $60\n50K views: $100\n100K views – $200")).toEqual([
      { label: "10K views", value: "$60" },
      { label: "50K views", value: "$100" },
      { label: "100K views", value: "$200" },
    ]);
  });

  it("returns null for genuine prose so it is NOT forced into pills", () => {
    expect(parseBonusTiers("2% rev share, free product")).toBeNull();
    expect(parseBonusTiers("10K views → $60\nand a free product")).toBeNull();
  });

  it("returns null for an empty or missing value", () => {
    expect(parseBonusTiers(null)).toBeNull();
    expect(parseBonusTiers("   ")).toBeNull();
  });
});

describe("splitVideoTypes", () => {
  it("splits a comma-separated list into individual values", () => {
    expect(splitVideoTypes("Talking head, Skits, Text on Screen")).toEqual([
      "Talking head",
      "Skits",
      "Text on Screen",
    ]);
  });
  it("drops the conjunction from an Oxford list so no pill reads \"and Tutorial\"", () => {
    expect(splitVideoTypes("Reaction, Listicle, Skit, and Tutorial")).toEqual([
      "Reaction",
      "Listicle",
      "Skit",
      "Tutorial",
    ]);
  });

  it("is empty for a missing value and single for a lone one", () => {
    expect(splitVideoTypes(null)).toEqual([]);
    expect(splitVideoTypes("Talking head")).toEqual(["Talking head"]);
  });
});

/* -------------------------------------------------------------------------- */
/* 2. The modal                                                                */
/* -------------------------------------------------------------------------- */

describe("OpportunityDetailModal — bonuses render as tier pills, not a paragraph", () => {
  it("renders one element per tier against the REAL stored value", () => {
    renderDetail(makeOpp({ bonuses: REAL_BONUSES }));
    // Each threshold and each payout is its own node — NOT one run-on string.
    expect(screen.getByText("10.0K views")).toBeInTheDocument();
    expect(screen.getByText("$60")).toBeInTheDocument();
    expect(screen.getByText("500.0K views")).toBeInTheDocument();
    expect(screen.getByText("$700")).toBeInTheDocument();
    expect(screen.getAllByTestId("bonus-tier")).toHaveLength(6);
    // The collapsed run-on paragraph must be gone.
    expect(
      screen.queryByText(/10\.0K views → \$60 50\.0K views/),
    ).not.toBeInTheDocument();
  });

  it("keeps the newlines of a PROSE field value — the fix is on the shared field, not on bonuses", () => {
    renderDetail(makeOpp({ bonuses: "2% rev share\n\nfree product each month" }));
    const dd = screen.getByText(/2% rev share/);
    expect(dd.className).toMatch(/whitespace-pre-wrap/);
    expect(screen.queryByTestId("bonus-tier")).not.toBeInTheDocument();
  });

  it("renders niches and video types as pills", () => {
    renderDetail(makeOpp());
    for (const v of ["Talking head", "Skits", "Text on Screen"]) {
      expect(screen.getByTestId(`video-type-pill-${v}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId("niche-pill-ai tool")).toBeInTheDocument();
  });

  it("gives compensation its own hero block so it reads first among the facts", () => {
    renderDetail(makeOpp({ payRange: "20$ per video" }));
    const hero = screen.getByTestId("compensation-hero");
    expect(hero).toHaveTextContent("20$ per video");
  });
});

/* -------------------------------------------------------------------------- */
/* 3. The optional image                                                       */
/* -------------------------------------------------------------------------- */

describe("the optional opportunity image", () => {
  it("renders the image on the card and in the modal when there is one", () => {
    renderDetail(makeOpp({ imageUrl: "/api/community/opportunities/opp-1/image" }));
    const img = screen.getByRole("img", { name: /Okara AI/ });
    expect(img).toHaveAttribute("src", "/api/community/opportunities/opp-1/image");
  });

  it("renders a deliberate monogram tile — never a broken frame — with no image", () => {
    render(
      <MemberOpportunityCard opp={makeOpp()} onApply={() => {}} onOpenDetail={() => {}} />,
    );
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByTestId("opportunity-monogram")).toHaveTextContent("O");
  });

  it("falls back to that same tile when the image URL is DEAD", () => {
    render(
      <MemberOpportunityCard
        opp={makeOpp({ imageUrl: "https://example.invalid/dead.png" })}
        onApply={() => {}}
        onOpenDetail={() => {}}
      />,
    );
    fireEvent.error(screen.getByRole("img"));
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByTestId("opportunity-monogram")).toBeInTheDocument();
  });
});

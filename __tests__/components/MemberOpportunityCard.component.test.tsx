// @vitest-environment jsdom
/**
 * MemberOpportunityCard + OpportunityDetailModal — the COLLAPSED browse card
 * and the detail surface behind it.
 *
 * Owner, 2026-07: "opportunities formatting looks super ugly ngl — should only
 * be name, small descriptions, and compensation — and then all the details
 * after you click on it." The card used to cram title + a 3-line pre-wrapped
 * description + niche chips + a "videoType · payRange · Due X · N slots" meta
 * line + a Bonuses line + moderation badges into one grid cell. These pin the
 * split:
 *
 *   1. the CARD renders name + description + compensation and NOTHING else
 *      (each moved field is asserted absent — an inverted guard, not a deleted
 *      one);
 *   2. clicking the card summary opens the DETAIL surface, which is where every
 *      moved field now lives;
 *   3. the apply gate survives the move: Apply shows only when the member can
 *      actually apply, and the card + detail never disagree.
 *
 * INHERITED GUARD (J5-2 [codex #4], defensive-read regression): the DB `niches`
 * column was TEXT[] with a DEFAULT but no NOT NULL while the wire type is a
 * required `string[]`. A raw NULL reaching the client made `opp.niches.length`
 * throw and blew up the whole browse grid. Niches no longer render on the card
 * at all, so that guard MOVED to the detail modal (which is what reads them
 * now) — it is not gone: a null/undefined `niches` must still render "no tags"
 * instead of throwing.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { createElement, type ReactNode } from "react";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { MemberOpportunityCard } from "@/components/community/MemberOpportunityCard";
import { OpportunityDetailModal } from "@/components/community/OpportunityDetailModal";
import type { MemberOpp } from "@/components/community/opportunities-shared";

// Keep the shared Button hermetic (no impersonation status fetch on mount).
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false, viewingName: null }),
}));

// framer-motion → plain elements (Modal animates its overlay + panel).
vi.mock("framer-motion", () => ({
  AnimatePresence: ({ children }: { children?: ReactNode }) => children ?? null,
  motion: new Proxy({} as Record<string, unknown>, {
    get:
      (_target, tag) =>
      (props: Record<string, unknown>) => {
        const {
          children,
          initial: _i,
          animate: _a,
          exit: _e,
          transition: _t,
          ...rest
        } = props;
        return createElement(String(tag), rest, children as ReactNode);
      },
  }),
}));

afterEach(cleanup);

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

function renderCard(opp: MemberOpp, handlers: { onApply?: () => void; onOpenDetail?: () => void } = {}) {
  return render(
    <MemberOpportunityCard
      opp={opp}
      onApply={handlers.onApply ?? (() => {})}
      onOpenDetail={handlers.onOpenDetail ?? (() => {})}
    />,
  );
}

describe("MemberOpportunityCard — collapsed to name + description + compensation", () => {
  it("renders the title, the description and the compensation", () => {
    renderCard(
      makeOpp({ title: "Launch UGC batch", description: "Short-form spec", payRange: "$100-200" }),
    );
    expect(screen.getByText("Launch UGC batch")).toBeInTheDocument();
    expect(screen.getByText("Short-form spec")).toBeInTheDocument();
    expect(screen.getByText("$100-200")).toBeInTheDocument();
  });

  it("says so when there is no compensation instead of leaving a gap", () => {
    renderCard(makeOpp({ payRange: null }));
    expect(screen.getByText("Compensation not specified")).toBeInTheDocument();
  });

  it("money-formats a bare numeric pay range", () => {
    renderCard(makeOpp({ payRange: "50-150" }));
    expect(screen.getByText("$50–$150")).toBeInTheDocument();
  });

  it("does NOT render niches, video type, deadline, slots or bonuses (they moved to the detail)", () => {
    renderCard(
      makeOpp({
        niches: ["fitness", "beauty"],
        videoType: "TikTok",
        deadline: "2099-07-20T00:00:00.000Z",
        slots: 3,
        bonuses: "2% rev share",
      }),
    );
    expect(screen.queryByText("fitness")).not.toBeInTheDocument();
    expect(screen.queryByText("beauty")).not.toBeInTheDocument();
    expect(screen.queryByText(/TikTok/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Due /)).not.toBeInTheDocument();
    expect(screen.queryByText(/3 slots/)).not.toBeInTheDocument();
    expect(screen.queryByText(/rev share/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Bonuses/)).not.toBeInTheDocument();
  });

  it("never pre-wraps the description on the card (a multi-line body cannot blow the card height apart)", () => {
    const { container } = renderCard(
      makeOpp({ description: "line one\nline two\nline three\nline four" }),
    );
    const body = screen.getByText(/line one/);
    expect(body.className).not.toMatch(/whitespace-pre-wrap/);
    expect(body.className).toMatch(/line-clamp-2/);
    expect(container.querySelector(".line-clamp-3")).toBeNull();
  });

  it("opens the detail surface when the card summary is clicked", () => {
    const onOpenDetail = vi.fn();
    renderCard(makeOpp(), { onOpenDetail });
    fireEvent.click(screen.getByRole("button", { name: /View details/ }));
    expect(onOpenDetail).toHaveBeenCalledTimes(1);
  });

  it("keeps the summary trigger and the Apply button as SEPARATE buttons (no nested interactive element)", () => {
    const { container } = renderCard(makeOpp());
    const summary = screen.getByRole("button", { name: /View details/ });
    const apply = screen.getByRole("button", { name: "Apply" });
    expect(summary.contains(apply)).toBe(false);
    expect(container.querySelectorAll("button button").length).toBe(0);
  });
});

describe("MemberOpportunityCard — the apply gate survived the collapse", () => {
  it("shows Apply for an OPEN row the member did not post and has not applied to", () => {
    const onApply = vi.fn();
    renderCard(makeOpp(), { onApply });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it("labels the referral apply path differently from the opportunity one", () => {
    renderCard(makeOpp({ kind: "REFERRAL" }));
    expect(screen.getByRole("button", { name: "Apply via referral" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Apply" })).not.toBeInTheDocument();
  });

  it("shows the application status pill instead of Apply once the member applied", () => {
    renderCard(makeOpp({ myApplication: { status: "PENDING" } }));
    expect(screen.getByText("Pending")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Apply/ })).not.toBeInTheDocument();
  });

  it.each([
    ["a full row", { full: true }, "Full"],
    ["an expired row", { effectiveStatus: "EXPIRED" as const }, "Expired"],
    ["a closed row", { effectiveStatus: "CLOSED" as const, status: "CLOSED" as const }, "Closed"],
    ["the member's own PENDING referral", { isMine: true, kind: "REFERRAL" as const, status: "PENDING" as const, effectiveStatus: "PENDING" as const }, "Pending approval"],
    ["the member's own REJECTED referral", { isMine: true, kind: "REFERRAL" as const, status: "REJECTED" as const, effectiveStatus: "REJECTED" as const }, "Not approved"],
    ["the member's own approved referral", { isMine: true, kind: "REFERRAL" as const }, "Your post"],
  ])("offers NO Apply button for %s (shows %s)", (_label, overrides, expected) => {
    renderCard(makeOpp(overrides as Partial<MemberOpp>));
    expect(screen.queryByRole("button", { name: /^Apply/ })).not.toBeInTheDocument();
    expect(screen.getByText(expected as string)).toBeInTheDocument();
  });
});

describe("OpportunityDetailModal — everything the card no longer shows", () => {
  function renderDetail(opp: MemberOpp | null, onApply: (o: MemberOpp) => void = () => {}) {
    return render(
      <OpportunityDetailModal opp={opp} onClose={() => {}} onApply={onApply} />,
    );
  }

  it("renders nothing while closed", () => {
    renderDetail(null);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders every field that moved off the card", () => {
    renderDetail(
      makeOpp({
        description: "The full brief\nwith line breaks",
        niches: ["fitness", "beauty"],
        videoType: "TikTok",
        bonuses: "2% rev share",
        deadline: "2099-07-20T00:00:00.000Z",
        slots: 3,
        externalLink: "https://example.com/brief",
        imageUrl: null,
      }),
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByText("Launch UGC batch")).toBeInTheDocument();
    expect(screen.getByText(/The full brief/)).toBeInTheDocument();
    expect(screen.getByText("fitness")).toBeInTheDocument();
    expect(screen.getByText("beauty")).toBeInTheDocument();
    expect(screen.getByText("TikTok")).toBeInTheDocument();
    expect(screen.getByText("2% rev share")).toBeInTheDocument();
    expect(screen.getByText("Jul 20")).toBeInTheDocument();
    expect(screen.getByText("3 slots")).toBeInTheDocument();
    expect(screen.getByText("$100-200")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /View brief/ })).toHaveAttribute(
      "href",
      "https://example.com/brief",
    );
  });

  it("is closeable (a labelled Close control) so the detail is never a trap", () => {
    renderDetail(makeOpp());
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("hands the SAME opportunity back to the application form when Apply is clicked", () => {
    const onApply = vi.fn();
    const opp = makeOpp();
    renderDetail(opp, onApply);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onApply).toHaveBeenCalledWith(opp);
  });

  it("offers NO Apply button in the detail for a row the member cannot apply to", () => {
    renderDetail(makeOpp({ full: true }));
    expect(screen.queryByRole("button", { name: /^Apply/ })).not.toBeInTheDocument();
    expect(screen.getAllByText("Full").length).toBeGreaterThan(0);
  });

  it("does NOT throw and renders NO niche tags when niches is null/undefined (raw-DB drift, J5-2) — FAILS on a bare `opp.niches.map`", () => {
    const opp = makeOpp({ niches: undefined as unknown as string[] });
    expect(() => renderDetail(opp)).not.toThrow();
    // The rest of the detail still renders (the title survives).
    expect(screen.getByText("Launch UGC batch")).toBeInTheDocument();
    expect(screen.queryByText("fitness")).not.toBeInTheDocument();
  });

  it("renders NO niche tags for an explicitly empty array (no drift, just empty)", () => {
    renderDetail(makeOpp({ niches: [] }));
    expect(screen.getByText("Launch UGC batch")).toBeInTheDocument();
    expect(screen.queryByText("fitness")).not.toBeInTheDocument();
  });
});

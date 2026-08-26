// @vitest-environment jsdom
/**
 * CommunityOpportunitiesBoard — the COLLAPSED leader row summary.
 *
 * The owner's "opportunities formatting looks super ugly ngl — should only be
 * name, small descriptions, and compensation, and then all the details after
 * you click on it" complaint was raised on the member browse grid, but the
 * LEADER board rendered the same crammed layout: the full pre-wrapped
 * description, the niche chips, the "videoType · payRange · Due X · N slots"
 * meta line and a Bonuses line, inline on every row of a vertical list, above
 * the applications drawer. A few long briefs pushed the moderation actions of
 * later rows off the screen.
 *
 * The leader row keeps the SAME summary contract as the member card (name +
 * 2-line description + compensation) but its detail is an in-row `aria-expanded`
 * disclosure rather than a modal — matching OpportunityApplicationsPanel, which
 * sits in the same row, and keeping a moderating leader in place instead of
 * throwing them into an overlay.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { createElement, type ReactNode } from "react";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";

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

import { LeaderOpportunitySummary } from "../CommunityOpportunitiesBoard";
import type { LeaderOpp } from "../opportunities-shared";

afterEach(cleanup);

function makeOpp(overrides: Partial<LeaderOpp> = {}): LeaderOpp {
  return {
    id: "opp-1",
    communityId: "comm-1",
    postedByUserId: "user-1",
    title: "Launch UGC batch",
    description: "Short-form spec",
    niches: ["fitness"],
    videoType: "TikTok",
    bonuses: "2% rev share",
    payRange: "50-150",
    deadline: "2099-07-20T00:00:00.000Z",
    slots: 3,
    externalLink: "https://example.com/brief",
    imageUrl: null,
    kind: "OPPORTUNITY",
    status: "OPEN",
    closeReason: null,
    openedAt: null,
    moderatedAt: null,
    closedAt: null,
    createdAt: "2026-07-16T00:00:00.000Z",
    updatedAt: "2026-07-16T00:00:00.000Z",
    applicationCount: 0,
    effectiveStatus: "OPEN",
    ...overrides,
  };
}

describe("LeaderOpportunitySummary — collapsed by default", () => {
  it("shows the name, a clamped description and the compensation", () => {
    render(<LeaderOpportunitySummary opp={makeOpp()} />);
    expect(screen.getByText("Launch UGC batch")).toBeInTheDocument();
    const body = screen.getByText("Short-form spec");
    expect(body.className).toMatch(/line-clamp-2/);
    expect(body.className).not.toMatch(/whitespace-pre-wrap/);
    // payRange "50-150" is the compensation field, money-formatted.
    expect(screen.getByText("$50–$150")).toBeInTheDocument();
  });

  it("says so when the post carries no compensation", () => {
    render(<LeaderOpportunitySummary opp={makeOpp({ payRange: null })} />);
    expect(screen.getByText("Compensation not specified")).toBeInTheDocument();
  });

  it("hides the niches, meta line, bonuses and brief link until Details is opened", () => {
    render(<LeaderOpportunitySummary opp={makeOpp()} />);
    expect(screen.queryByText("fitness")).not.toBeInTheDocument();
    expect(screen.queryByText(/TikTok/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Bonuses/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /View brief/ })).not.toBeInTheDocument();
  });

  it("expands every hidden field on click and collapses again (aria-expanded tracks it)", () => {
    render(<LeaderOpportunitySummary opp={makeOpp()} />);
    const toggle = screen.getByRole("button", { name: /Details/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("fitness")).toBeInTheDocument();
    expect(screen.getByText(/TikTok · Due Jul 20 · 3 slots/)).toBeInTheDocument();
    expect(screen.getByText(/2% rev share/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /View brief/ })).toHaveAttribute(
      "href",
      "https://example.com/brief",
    );

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("fitness")).not.toBeInTheDocument();
  });

  it("shows the full, pre-wrapped description inside the expanded detail", () => {
    render(
      <LeaderOpportunitySummary
        opp={makeOpp({ description: "line one\nline two" })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Details/ }));
    const paragraphs = screen.getAllByText(/line one/);
    expect(paragraphs.some((p) => /whitespace-pre-wrap/.test(p.className))).toBe(true);
  });

  it("offers NO Details toggle when there is nothing behind it", () => {
    render(
      <LeaderOpportunitySummary
        opp={makeOpp({
          description: null,
          niches: [],
          videoType: null,
          bonuses: null,
          deadline: null,
          slots: null,
          externalLink: null,
          imageUrl: null,
        })}
      />,
    );
    expect(screen.queryByRole("button", { name: /Details/ })).not.toBeInTheDocument();
  });

  it("does NOT throw when niches arrives null from the wire (J5-2 defensive read)", () => {
    const opp = makeOpp({ niches: undefined as unknown as string[] });
    expect(() => render(<LeaderOpportunitySummary opp={opp} />)).not.toThrow();
    fireEvent.click(screen.getByRole("button", { name: /Details/ }));
    expect(screen.getByText("Launch UGC batch")).toBeInTheDocument();
  });

  it("still surfaces the tombstoned-poster note inside the detail", () => {
    render(<LeaderOpportunitySummary opp={makeOpp({ postedByUserId: null })} />);
    fireEvent.click(screen.getByRole("button", { name: /Details/ }));
    expect(screen.getByText("Posted by a former member")).toBeInTheDocument();
  });
});

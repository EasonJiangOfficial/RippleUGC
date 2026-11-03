// @vitest-environment jsdom
/**
 * MemberOpportunitiesView — card → detail → APPLICATION FORM wiring.
 *
 * Owner, 2026-07: "the apply button should go to the application form unless
 * its referral can be diff". The application form is the modal that POSTs to
 * `/api/community/[communityId]/opportunities/[id]/applications` (there is no
 * other application surface in the app — the leader reads those rows back in
 * OpportunityApplicationsPanel). After the card collapse there are now TWO
 * Apply entry points (the collapsed card and the new detail modal) and both
 * must land on that one form for the RIGHT opportunity.
 *
 * These pin:
 *   1. clicking a card opens the detail modal (where the moved fields live);
 *   2. Apply from INSIDE the detail closes it and opens the application form;
 *   3. sending the form POSTs to that opportunity's applications endpoint and
 *      flips the card to "Pending";
 *   4. the REFERRAL difference: same form, referral framing + the off-platform
 *      brief link (an OPPORTUNITY does not get the referral copy);
 *   5. a row the member cannot apply to has no Apply button at all, so the
 *      form is unreachable for it.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { createElement, type ReactNode } from "react";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import type { MemberOpp } from "../opportunities-shared";
import { pickOption, selectedText } from "@/__tests__/helpers/select-field";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false, viewingName: null }),
}));

// The real ToastProvider hands out a STABLE actions object; a mock that
// rebuilds it every render changes `loadBrowse`'s identity, re-fires the view's
// load effect on every render and silently refetches over local state (exactly
// what lib/toast-context.tsx's split-context comment warns about).
vi.mock("@/lib/toast-context", () => {
  const actions = {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  };
  return { useToast: () => actions };
});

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

import { MemberOpportunitiesView } from "../MemberOpportunitiesView";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function makeOpp(overrides: Partial<MemberOpp> = {}): MemberOpp {
  return {
    id: "opp-1",
    title: "Launch UGC batch",
    description: "Short-form spec",
    niches: ["fitness"],
    videoType: "TikTok",
    bonuses: "2% rev share",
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

function stubFetch(opps: MemberOpp[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).includes("/applications")) {
        return {
          ok: true,
          status: 201,
          json: async () => ({ application: { id: "app-1", status: "PENDING" } }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ opportunities: opps, nextCursor: null }),
      };
    }) as unknown as typeof fetch,
  );
  return calls;
}

/**
 * Only chips (spans) count as rendered detail. The niche filter is the
 * standard dropdown now (owner 2026-10-29), whose options mount only while it
 * is open, so a closed filter no longer lists niches; the OPTION filter stays
 * so an open menu can never be mistaken for a chip.
 */
function nicheChips(niche: string): HTMLElement[] {
  return screen.queryAllByText(niche).filter((el) => el.tagName !== "OPTION");
}

async function renderBoard(opps: MemberOpp[]) {
  const calls = stubFetch(opps);
  render(<MemberOpportunitiesView communityId="c1" />);
  await waitFor(() => expect(screen.getByText("Launch UGC batch")).toBeInTheDocument());
  return calls;
}

describe("MemberOpportunitiesView — the niche filter", () => {
  it("filters by the picked niche and 'All niches' drops the param (never a sentinel)", async () => {
    const calls = await renderBoard([makeOpp()]);
    const filter = screen.getByLabelText("Filter by niche");
    expect(selectedText(filter)).toBe("All niches");

    await pickOption(filter, "fitness");
    await waitFor(() =>
      expect(calls.some((c) => new URL(c.url, "http://x").searchParams.get("niche") === "fitness")).toBe(true),
    );

    const before = calls.length;
    await pickOption(screen.getByLabelText("Filter by niche"), "All niches");
    expect(selectedText(screen.getByLabelText("Filter by niche"))).toBe("All niches");
    await waitFor(() => expect(calls.length).toBeGreaterThan(before));
    const last = new URL(calls[calls.length - 1].url, "http://x");
    expect(last.searchParams.has("niche")).toBe(false);
    expect(calls.map((c) => c.url).join(" ")).not.toContain("__select_empty__");
  });

  it("keeps naming the applied niche when the filtered results come back empty", async () => {
    const opps = [makeOpp()];
    const calls = await renderBoard(opps);
    // Every fetch from here on returns nothing, so no result carries "fitness".
    opps.length = 0;
    await pickOption(screen.getByLabelText("Filter by niche"), "fitness");
    await waitFor(() => expect(screen.queryByText("Launch UGC batch")).toBeNull());
    expect(
      calls.some((c) => new URL(c.url, "http://x").searchParams.get("niche") === "fitness"),
    ).toBe(true);
    // The filter is still applied, so the trigger must say so, not go blank.
    expect(selectedText(screen.getByLabelText("Filter by niche"))).toBe("fitness");
  });
});

describe("MemberOpportunitiesView — the card opens the detail", () => {
  it("shows the moved fields only after the card is clicked", async () => {
    await renderBoard([makeOpp()]);
    expect(nicheChips("fitness")).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: /View details/ }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(nicheChips("fitness").length).toBe(1);
    expect(screen.getByText("TikTok")).toBeInTheDocument();
    expect(screen.getByText("2% rev share")).toBeInTheDocument();
  });
});

describe("MemberOpportunitiesView — Apply goes to the application form", () => {
  it("from the collapsed card", async () => {
    await renderBoard([makeOpp()]);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByText("Apply: Launch UGC batch")).toBeInTheDocument();
    expect(screen.getByLabelText("Note (optional)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send application" })).toBeInTheDocument();
  });

  it("from inside the detail modal — and the detail closes behind it", async () => {
    await renderBoard([makeOpp()]);
    fireEvent.click(screen.getByRole("button", { name: /View details/ }));
    // The card behind the overlay still has its own Apply button — take the
    // one INSIDE the dialog, which is the whole point of this test.
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Apply" }),
    );

    expect(screen.getByText("Apply: Launch UGC batch")).toBeInTheDocument();
    // The detail's own content is gone — one dialog at a time.
    expect(nicheChips("fitness")).toEqual([]);
  });

  it("POSTs the note to THAT opportunity's applications endpoint and flips the card to Pending", async () => {
    const calls = await renderBoard([makeOpp()]);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    fireEvent.change(screen.getByLabelText("Note (optional)"), {
      target: { value: "  I shoot talking-head daily  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send application" }));

    await waitFor(() =>
      expect(
        calls.some((c) => c.url === "/api/community/c1/opportunities/opp-1/applications"),
      ).toBe(true),
    );
    const post = calls.find((c) => c.url.includes("/applications"))!;
    expect(post.init?.method).toBe("POST");
    expect(JSON.parse(String(post.init?.body))).toEqual({
      note: "I shoot talking-head daily",
    });
    await waitFor(() => expect(screen.getByText("Pending")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /^Apply/ })).not.toBeInTheDocument();
  });

  it("shows the referral framing + the off-platform brief for a REFERRAL, and neither for an OPPORTUNITY", async () => {
    await renderBoard([
      makeOpp({ kind: "REFERRAL", externalLink: "https://example.com/brief" }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Apply via referral" }));

    expect(screen.getByText("Apply via referral: Launch UGC batch")).toBeInTheDocument();
    expect(screen.getByText(/the brief lives off-platform/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open the brief/ })).toHaveAttribute(
      "href",
      "https://example.com/brief",
    );
    // Still the SAME in-app form — a referral application is recorded so the
    // leader's applications queue sees it.
    expect(screen.getByRole("button", { name: "Send application" })).toBeInTheDocument();

    cleanup();
    vi.unstubAllGlobals();
    await renderBoard([makeOpp({ kind: "OPPORTUNITY" })]);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.queryByText(/the brief lives off-platform/)).not.toBeInTheDocument();
  });

  it("has no Apply entry point at all for a row the member cannot apply to", async () => {
    await renderBoard([makeOpp({ full: true })]);
    expect(screen.queryByRole("button", { name: /^Apply/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /View details/ }));
    expect(screen.queryByRole("button", { name: /^Apply/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Note (optional)")).not.toBeInTheDocument();
  });
});

// @vitest-environment jsdom
/**
 * /campaigns/boosted-picker — REGRESSION: the copy must never promise "free"
 * for a selection that the arithmetic will actually charge for.
 *
 * The route compared a selection against the TOTAL allowance instead of the
 * REMAINING one (app/api/campaigns/boosted-picker/route.ts), and this page
 * mirrored the same mistake at its own cap (`limit = entitledCount`, not
 * `entitledCount - alreadyBoosted.length`). The two bugs together produced
 * the actual incident: a page reading "3 free included" that silently
 * charged 150 credits. This file walks every state the picker can render and
 * asserts the copy matches what a selection in that state would actually
 * cost.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import BoostedSlotPickerPage from "@/app/campaigns/boosted-picker/page";
import { BOOSTED_BENEFIT_HEADLINE } from "@/lib/plan/boosted-campaigns";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

vi.mock("framer-motion", () => {
  const React = require("react");
  const passthrough = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, whileTap, whileHover, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

interface PickerCampaign {
  id: string;
  name: string;
  color: string | null;
  boosted: boolean;
}

function mockGet(entitledCount: number, campaigns: PickerCampaign[], eligible = entitledCount > 0) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ available: true, eligible, entitledCount, campaigns }),
    }),
  );
}

const normal = (id: string): PickerCampaign => ({ id, name: id, color: "#111", boosted: false });
const boosted = (id: string): PickerCampaign => ({ id, name: id, color: "#111", boosted: true });

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("the copy shown for a given state matches the amount that state charges", () => {
  it("0 of 3 used: says 3 free, and 3 may be picked for nothing", async () => {
    mockGet(3, [normal("c1"), normal("c2"), normal("c3")]);
    render(<BoostedSlotPickerPage />);

    await waitFor(() => expect(screen.getByText(/3 free boosted campaigns/i)).toBeInTheDocument());
    expect(screen.getByText(/pick up to 3 of your campaigns/i)).toBeInTheDocument();
    expect(screen.getByText(/0 of 3 selected/i)).toBeInTheDocument();
  });

  it("1-2 of 3 used: says what's actually LEFT, not the plan total", async () => {
    // 1 already boosted -> only 2 of the plan's 3 are still free. Pre-fix
    // this rendered "3 free boosted campaigns" here — a lie, since the 3rd
    // pick in this state would have charged 50 credits.
    mockGet(3, [normal("c1"), normal("c2"), boosted("b1")]);
    render(<BoostedSlotPickerPage />);

    await waitFor(() => expect(screen.getByText(/2 free boosted campaigns/i)).toBeInTheDocument());
    expect(screen.getByText(/pick up to 2 of your campaigns/i)).toBeInTheDocument();
    expect(screen.queryByText(/3 free boosted campaigns/i)).not.toBeInTheDocument();
  });

  it("exactly 3 of 3 used: says slots are USED UP, not that the plan includes none", async () => {
    mockGet(3, [boosted("b1"), boosted("b2"), boosted("b3")]);
    render(<BoostedSlotPickerPage />);

    // Pre-fix this fell into the `limit === 0` branch, which reused the
    // zero-entitlement plan's copy ("doesn't include any free boosted
    // campaigns") — false for a PRO/MAX creator who has 3 included and used
    // all of them.
    await waitFor(() =>
      expect(screen.getByText(/already used all 3/i)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/doesn't include any free boosted campaigns/i)).not.toBeInTheDocument();
  });

  it("a plan with 0 included: says the plan includes none (this copy was always correct)", async () => {
    mockGet(0, [], false);
    render(<BoostedSlotPickerPage />);

    await waitFor(() =>
      expect(screen.getByText(/doesn't include any free boosted campaigns/i)).toBeInTheDocument(),
    );
  });

  it("more than the remaining allowance: the picker itself refuses to select beyond what's actually free", async () => {
    // 1 already boosted -> 2 remaining. Clicking a 3rd normal campaign must
    // not be selectable — the cap is the REMAINING count, not the total.
    mockGet(3, [normal("c1"), normal("c2"), normal("c3"), boosted("b1")]);
    const user = userEvent.setup();
    render(<BoostedSlotPickerPage />);

    await waitFor(() => expect(screen.getByText(/2 free boosted campaigns/i)).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "c1" }));
    await user.click(screen.getByRole("button", { name: "c2" }));
    expect(screen.getByText(/2 of 2 selected/i)).toBeInTheDocument();

    // A 3rd pick is disabled and does not increase the count.
    await user.click(screen.getByRole("button", { name: "c3" }));
    expect(screen.getByText(/2 of 2 selected/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "c3" })).toBeDisabled();
  });
});

describe("a 200 whose results all failed is NOT a successful boost", () => {
  it("PARTNER_CALL_REQUIRED results stay on the picker and do not say campaigns were boosted", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: { method?: string }) => {
      if (init?.method === "POST") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            entitledCount: 3,
            results: [
              { campaignId: "c1", ok: false, reason: "PARTNER_CALL_REQUIRED" },
              { campaignId: "c2", ok: false, reason: "PARTNER_CALL_REQUIRED" },
            ],
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          available: true,
          eligible: true,
          entitledCount: 3,
          campaigns: [normal("c1"), normal("c2"), normal("c3")],
        }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<BoostedSlotPickerPage />);

    await waitFor(() => expect(screen.getByText(/3 free boosted campaigns/i)).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "c1" }));
    await user.click(screen.getByRole("button", { name: "c2" }));
    await user.click(screen.getByRole("button", { name: /boost 2 and continue/i }));

    await waitFor(() =>
      expect(screen.getByText(/book a partner call for each selected campaign/i)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/campaigns boosted/i)).not.toBeInTheDocument();
  });
});

describe("the benefit copy — a price with no value beside it reads as a tax", () => {
  it("states what boosting DOES, not just what it costs, and never resurrects the deleted in-app warmup or internal vocabulary", async () => {
    mockGet(3, [normal("c1"), normal("c2"), normal("c3")]);
    render(<BoostedSlotPickerPage />);

    await waitFor(() => expect(screen.getByText(BOOSTED_BENEFIT_HEADLINE)).toBeInTheDocument());
    expect(screen.queryByText(/auto[\s-]?warmup/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/partner rail/i)).not.toBeInTheDocument();
  });
});

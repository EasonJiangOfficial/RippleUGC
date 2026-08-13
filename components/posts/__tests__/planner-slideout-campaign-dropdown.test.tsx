// @vitest-environment jsdom
/**
 * The "pick a campaign" picker (composing a new post with no campaign
 * pre-assigned) must render as a single dropdown control, not a stacked
 * list of full-width rows — one per campaign — eating the slideout (owner:
 * "what happened to this being a dropdown"). Ported from the V2 branch's
 * `planner-slideout-ugc-deal-dropdown.test.tsx` (feat/ripple-v2-hyper-credits),
 * adapted to production's copy ("Campaign", not "UGC Deal") and its actual
 * warning-text classes (amber utility classes, not V2 design tokens).
 *
 * Also pins the account re-seeding side effect: selecting a campaign must
 * still re-derive the selected-accounts set from that campaign's
 * connectedAccounts (filtering out expired tokens), exactly like the old
 * button's onClick did. This is the thing most likely to be silently
 * dropped in a port from onClick to onValueChange.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "user-1", email: "u@example.com" } },
    status: "authenticated",
  }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

vi.mock("next/dynamic", () => ({
  default: () => {
    const DynamicStub = () => null;
    return DynamicStub;
  },
}));

vi.mock("@/components/campaigns/InspirationSection", () => ({
  InspirationSection: () => null,
}));

const campaigns = [
  {
    id: "camp-1",
    name: "Summer Drop",
    color: "#3b82f6",
    connectedAccounts: [
      { id: "acct-1", platform: "TIKTOK", username: "summer1", tokenExpiresAt: null },
    ],
  },
  {
    id: "camp-2",
    name: "Fall Launch",
    color: "#22c55e",
    connectedAccounts: [
      { id: "acct-2", platform: "INSTAGRAM", username: "fall1", tokenExpiresAt: null },
      // Expired token — must be filtered OUT of the re-seeded selection.
      {
        id: "acct-3",
        platform: "TIKTOK",
        username: "fall2-expired",
        tokenExpiresAt: "2020-01-01T00:00:00.000Z",
      },
    ],
  },
  { id: "camp-3", name: "Holiday Push", color: "#ef4444", connectedAccounts: [] },
];

function slideoutProps(over: Record<string, unknown> = {}) {
  return {
    open: true,
    onClose: vi.fn(),
    // Empty campaignId + no existingPostId = the "let user pick" path
    // (`needsCampaignPicker`).
    campaignId: "",
    campaignName: "",
    campaignColor: "#3b82f6",
    campaignAccounts: [],
    campaigns,
    prefillDate: "2026-06-09",
    onPostCreated: vi.fn(),
    ...over,
  } as React.ComponentProps<typeof PlannerSlideout>;
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: false, json: async () => ({}) })),
  );
});

describe("PlannerSlideout — campaign picker is a dropdown", () => {
  it("renders a single combobox, not one row per campaign", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);

    // "UGC Deal" on this branch, "Campaign" on production. The picker was
    // renamed here; the test came across in the forward-merge still asserting
    // production's copy. Retargeted rather than relaxed — it still pins that
    // exactly one labelled combobox renders, which is the whole point.
    expect(await screen.findByText("UGC Deal")).toBeInTheDocument();
    // Exactly one combobox control on mount.
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    // The options are NOT persistent rows in the document before the
    // dropdown is opened — the old UI rendered a <button> per campaign.
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Summer Drop" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Fall Launch" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Holiday Push" })).not.toBeInTheDocument();
    // Unselected validation message still renders in its warning color.
    const warning = screen.getByText("Select a campaign to continue");
    // Production paints this with raw Tailwind (`text-amber-600` plus a
    // `dark:` twin); V2 uses the semantic token, which answers both themes
    // from one class and is what this branch's palette guard requires. Assert
    // the WARNING ROLE, not a hex-bearing utility — that is the property worth
    // pinning, and it survives a palette retune.
    expect(warning.className).toContain("var(--color-warning)");
  });

  it("selecting an option fires the same handler, shows the selected value, and re-seeds accounts from the campaign (filtering expired tokens)", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);

    const trigger = screen.getByRole("combobox");
    fireEvent.click(trigger);

    const option = await screen.findByRole("option", { name: /Fall Launch/i });
    fireEvent.click(option);

    // Selecting a campaign flips `needsCampaignPicker` false — the section
    // swaps to the campaign Badge, same as it did before the dropdown
    // change. Its presence proves the click drove the real
    // `setSelectedCampaignId` state (not a no-op dropdown).
    expect(await screen.findByText("Fall Launch")).toBeInTheDocument();
    expect(screen.queryByText("Select a campaign to continue")).not.toBeInTheDocument();

    // Account re-seeding side effect: the picker's onValueChange must do
    // what the old button's onClick did — call setSelectedAccounts from the
    // newly-picked campaign's connectedAccounts (filtering out expired
    // tokens). Assert the actual checkbox `checked` state, not just that
    // the account is listed: `validAccounts` (derived from `campaignAccounts`
    // = activeCampaign.connectedAccounts) would render acct-2 regardless of
    // whether the re-seed ran — checked state is the only thing that proves
    // `setSelectedAccounts` fired.
    const checkbox = await screen.findByTestId("account-checkbox-acct-2");
    const input = checkbox.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(input.checked).toBe(true);

    // The expired account (acct-3) is excluded from `validAccounts` entirely
    // (component-level filter, independent of the picker), so it never
    // renders a checkbox at all — confirms the fixture's expired token
    // wasn't accidentally treated as valid.
    expect(screen.queryByTestId("account-checkbox-acct-3")).not.toBeInTheDocument();
  });
});

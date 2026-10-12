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
import { render, screen, fireEvent, within } from "@testing-library/react";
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
      { id: "acct-1", platform: "TIKTOK", username: "summer1", boostedFacebookCrosspost: null, tokenExpiresAt: null },
    ],
  },
  {
    id: "camp-2",
    name: "Fall Launch",
    color: "#22c55e",
    connectedAccounts: [
      { id: "acct-2", platform: "INSTAGRAM", username: "fall1", boostedFacebookCrosspost: null, tokenExpiresAt: null },
      // Expired token — must be filtered OUT of the re-seeded selection.
      {
        id: "acct-3",
        platform: "TIKTOK",
        username: "fall2-expired",
        boostedFacebookCrosspost: null, tokenExpiresAt: "2020-01-01T00:00:00.000Z",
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
    // Ripple x Linear redesign (docs/design/RIPPLE-LINEAR-SPEC.md): this used
    // to pin `text-amber-600 dark:text-amber-400`, a raw Tailwind pair that
    // cannot follow a theme. The assertion is the same one, said in the way
    // the design language says it: ONE warning token, both themes.
    const warning = screen.getByText("Select a UGC deal to continue");
    expect(warning).toHaveClass("text-[var(--color-warning)]");
  });

  it("selecting an option fires the same handler, shows the selected value, and re-seeds accounts from the campaign (filtering expired tokens)", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);

    const trigger = screen.getByRole("combobox");
    fireEvent.click(trigger);

    const option = await screen.findByRole("option", { name: /Fall Launch/i });
    fireEvent.click(option);

    // Selecting a campaign updates the SAME trigger (it stays a live
    // dropdown afterward — the picker never freezes into a dead static tag,
    // see the "still changeable" describe block below). Scoped to the
    // trigger specifically: Radix also renders a visually-hidden native
    // <select> with every option's text for form semantics, so an
    // unscoped `findByText` matches twice once a value is selected.
    expect(within(screen.getByRole("combobox")).getByText("Fall Launch")).toBeInTheDocument();
    expect(screen.queryByText("Select a UGC deal to continue")).not.toBeInTheDocument();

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

describe("PlannerSlideout — an already-assigned campaign is still changeable", () => {
  it("renders the SAME dropdown (not a dead static tag) pre-selected to the current campaign, populated with every postable option", async () => {
    render(
      <PlannerSlideout
        {...slideoutProps({
          // Opened already scoped to camp-1 — the "planner row already has a
          // campaign" case (`initialCampaignId` truthy).
          campaignId: "camp-1",
          campaignName: "Summer Drop",
          campaignAccounts: campaigns[0].connectedAccounts,
        })}
      />,
    );

    // It's a live combobox, not a Badge — the fix under test.
    const trigger = await screen.findByRole("combobox");
    expect(trigger).toHaveTextContent("Summer Drop");

    fireEvent.click(trigger);
    // Every postable campaign is a selectable option, including the one
    // that's already selected AND the ones it isn't.
    expect(await screen.findByRole("option", { name: /Summer Drop/i })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Fall Launch/i })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Holiday Push/i })).toBeInTheDocument();
  });

  it("switching to a different campaign re-seeds selected accounts from the NEW campaign, dropping the old campaign's accounts — this is a CHANGE, not an initial pick", async () => {
    render(
      <PlannerSlideout
        {...slideoutProps({
          campaignId: "camp-1",
          campaignName: "Summer Drop",
          campaignAccounts: campaigns[0].connectedAccounts,
        })}
      />,
    );

    // Starting state: camp-1's account is pre-selected (the compose form's
    // default "select all valid accounts" behaviour for a fresh draft).
    const oldAccountCheckbox = await screen.findByTestId("account-checkbox-acct-1");
    expect(
      (oldAccountCheckbox.querySelector('input[type="checkbox"]') as HTMLInputElement).checked,
    ).toBe(true);

    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(await screen.findByRole("option", { name: /Fall Launch/i }));

    // The trigger now reflects the CHANGE.
    expect(await screen.findByRole("combobox")).toHaveTextContent("Fall Launch");

    // camp-1's account no longer even renders (the account list itself
    // follows the selected campaign) — proves this isn't just a leftover
    // stale `selectedAccounts` entry hidden from view.
    expect(screen.queryByTestId("account-checkbox-acct-1")).not.toBeInTheDocument();

    // camp-2's non-expired account is checked — the re-seed side effect ran
    // on the CHANGE, exactly like it does on an initial pick.
    const newAccountCheckbox = await screen.findByTestId("account-checkbox-acct-2");
    expect(
      (newAccountCheckbox.querySelector('input[type="checkbox"]') as HTMLInputElement).checked,
    ).toBe(true);
    expect(screen.queryByTestId("account-checkbox-acct-3")).not.toBeInTheDocument();
  });

  /**
   * ⛳ REWRITTEN 2026-08-31, not deleted. The owner looked at this exact state
   * on the rendered page and said, of the reason line under the pill,
   * *"remove this"* — a switcher that cannot switch does not need a sentence
   * explaining that it cannot. So the assertion that USED to live here
   * (`getByText("No other UGC deals available to switch to")`) now asserts the
   * opposite, deliberately.
   *
   * What this case still pins, and why the test is kept: the fallback must
   * render the deal's IDENTITY (the pill) and must NOT render a combobox. That
   * is the actual contract — a fixed deal is still named, it just stops
   * pretending to be a control. Only the explanatory line went.
   */
  it("falls back to a static pill, with no combobox and no reason line, when there is no OTHER campaign to switch to", async () => {
    render(
      <PlannerSlideout
        {...slideoutProps({
          campaignId: "camp-1",
          campaignName: "Summer Drop",
          campaignAccounts: campaigns[0].connectedAccounts,
          // Only one postable campaign in the whole list — nothing to
          // switch to.
          campaigns: [campaigns[0]],
        })}
      />,
    );

    expect(await screen.findByText("Summer Drop")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(
      screen.queryByText("No other UGC deals available to switch to"),
    ).not.toBeInTheDocument();
  });
});

// @vitest-environment jsdom
/**
 * The "pick a campaign" picker (composing a new post with no campaign
 * pre-assigned) must render as a single dropdown control, not a stacked
 * list of full-width rows — one per campaign — eating the slideout (owner
 * screenshot, five rows). Also covers the "UGC Deal" relabel (Campaigns ->
 * UGC Deals) and that the color dot + selection handler survive the swap
 * to the shadcn Select primitive.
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
  { id: "camp-1", name: "Summer Drop", color: "#3b82f6", connectedAccounts: [] },
  { id: "camp-2", name: "Fall Launch", color: "#22c55e", connectedAccounts: [] },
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

describe("PlannerSlideout — UGC deal picker is a dropdown", () => {
  it("renders a single combobox labeled 'UGC Deal', not one row per option", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);

    expect(await screen.findByText("UGC Deal")).toBeInTheDocument();
    // Exactly one combobox control on mount.
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    // The options are NOT persistent rows in the document before the
    // dropdown is opened — the old UI rendered a <button> per campaign, and
    // Radix's closed Select doesn't mount its option listbox at all (the
    // hidden native <select>'s bubbled <option> text doesn't count as a row).
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Summer Drop" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Fall Launch" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Holiday Push" })).not.toBeInTheDocument();
    // Unselected validation message still renders in its warning color.
    const warning = screen.getByText("Select a campaign to continue");
    expect(warning).toHaveClass("text-[var(--color-warning)]");
  });

  it("selecting an option fires the same handler and shows the selected value", async () => {
    render(<PlannerSlideout {...slideoutProps()} />);

    const trigger = screen.getByRole("combobox");
    fireEvent.click(trigger);

    const option = await screen.findByRole("option", { name: /Fall Launch/i });
    fireEvent.click(option);

    // UPDATED, 2026-08-14 (forward-merge, PR #1309): selecting a campaign no
    // longer swaps the section to a static Badge when MORE THAN ONE postable
    // campaign exists (this fixture has three) — the dropdown now stays
    // mounted so the creator can switch again without reopening anything.
    // That means the selected value shows up in TWO places at once by
    // design: the trigger's own `SelectValue` text, and Radix's hidden
    // native `<select>` proxy's matching `<option>` (kept mounted for
    // autofill/accessibility) — both legitimately carry "Fall Launch" now,
    // so a bare `findByText` is ambiguous. Scoping to the trigger is what
    // still proves the click drove the real `setSelectedCampaignId` state
    // (not a no-op dropdown), without asserting the now-untrue "swaps to a
    // Badge" behaviour.
    expect(
      await within(trigger).findByText("Fall Launch"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Select a campaign to continue")).not.toBeInTheDocument();
  });
});

// @vitest-environment jsdom
/**
 * BrandSettingsSections — `isOwner` wiring (authorization-UX fix, 2026-07-22).
 *
 * FINDING fixed: the brand facet group now renders for OWNER *or* MANAGER
 * (app/settings/page.tsx, sessionManagesBrandOrg), but several cards inside it
 * stay OWNER-only server-side. Before this fix a manager saw fully-interactive
 * owner-only controls that 403'd on Save — and the merged Program Details card
 * (which fires a Promise.all of PATCH /api/brand/settings [owner-only] +
 * PATCH /api/brand/campaign [manager-OK]) could PARTIALLY save: campaign
 * fields persisting while brand-identity fields silently 403'd.
 *
 * Every downstream card is stubbed to a marker that captures its `disabled`
 * prop — this file asserts ONLY the gate decisions BrandSettingsSections
 * itself owns (isOwner → disabled derivation, inline Program Details/Brand
 * Colors/Danger Zone disabling), never a sub-card's internals (those have
 * their own test files).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

// A STABLE object (not a fresh literal per call): the real useToast() (see
// lib/toast-context.tsx) returns a useMemo'd, reference-stable object.
// BrandSettingsSections's mount effect depends on `[fetchSettings]`, and
// fetchSettings is a useCallback keyed on `[toast]` — a per-call `{...}`
// mock here would break that memoization and refetch on every render.
const toastMock = {
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
};
vi.mock("@/lib/toast-context", () => ({
  useToast: () => toastMock,
}));

vi.mock("@/components/brand/approval/ApprovalModeCard", () => ({
  ApprovalModeCard: () => <div data-testid="card-approval-mode" />,
}));
vi.mock("@/components/settings/CreatorAlertEmailCard", () => ({
  CreatorAlertEmailCard: () => <div data-testid="card-creator-alert-email" />,
}));
vi.mock("@/components/settings/PayoutCycleCard", () => ({
  PayoutCycleCard: () => <div data-testid="card-payout-cycle" />,
}));
vi.mock("@/components/settings/VisibilitySettingsCard", () => ({
  VisibilitySettingsCard: ({ disabled }: { disabled?: boolean }) => (
    <div data-testid="card-visibility" data-disabled={String(!!disabled)} />
  ),
}));
vi.mock("@/components/settings/FeaturesSettingsCard", () => ({
  FeaturesSettingsCard: ({ disabled }: { disabled?: boolean }) => (
    <div data-testid="card-features" data-disabled={String(!!disabled)} />
  ),
}));
vi.mock("@/components/settings/SidebarItemsSettingsCard", () => ({
  SidebarItemsSettingsCard: ({ disabled }: { disabled?: boolean }) => (
    <div data-testid="card-sidebar-items" data-disabled={String(!!disabled)} />
  ),
}));
vi.mock("@/components/settings/MemberDashboardVisibilityCard", () => ({
  MemberDashboardVisibilityCard: ({ disabled }: { disabled?: boolean }) => (
    <div data-testid="card-member-dashboard" data-disabled={String(!!disabled)} />
  ),
}));
// Member blocks (owner, 2026-08-08 — "allow managers to turn off or on what
// blocks students see"). Stubbed like its sibling cards so this suite keeps
// testing the COMPOSER (which cards mount, with which disabled flag), not the
// card's own internals — those are pinned by MemberBlocksSettingsCard.test.tsx.
vi.mock("@/components/settings/MemberBlocksSettingsCard", () => ({
  MemberBlocksSettingsCard: ({
    disabled,
    inert,
  }: {
    disabled?: boolean;
    inert?: boolean;
  }) => (
    <div
      data-testid="card-member-blocks"
      data-disabled={String(!!disabled)}
      data-inert={String(!!inert)}
    />
  ),
}));
vi.mock("@/components/settings/MemberStatusSettings", () => ({
  MemberStatusSettings: () => <div data-testid="card-member-statuses" />,
}));

import { BrandSettingsSections } from "@/components/settings/BrandSettingsSections";

const fetchMock = vi.fn();

function stubFetch() {
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    const href = String(url);
    if (href.includes("/api/brand/campaign")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({}),
      });
    }
    return Promise.resolve({
      ok: true,
      text: () =>
        Promise.resolve(
          JSON.stringify({
            brandName: "Acme",
            name: "Jane",
            brandWebsite: "https://acme.example",
            brandLogo: "",
            brandColors: { primary: "#3B82F6", secondary: "#06B6D4" },
          }),
        ),
    });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  stubFetch();
  vi.stubGlobal("fetch", fetchMock);
});

async function renderCard(isOwner?: boolean) {
  const utils = render(
    isOwner === undefined ? (
      <BrandSettingsSections />
    ) : (
      <BrandSettingsSections isOwner={isOwner} />
    ),
  );
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  // Wait for the loading spinner to clear.
  await screen.findByText("Program Details");
  return utils;
}

describe("BrandSettingsSections · owner (isOwner=true, default)", () => {
  it("Program Details is fully interactive, no Owner-only badge", async () => {
    await renderCard();
    expect(
      screen.getByRole("button", { name: /save program details/i }),
    ).not.toBeDisabled();
    expect(screen.queryByText(/owner only/i)).toBeNull();
  });

  it("Brand Colors and Danger Zone stay enabled", async () => {
    await renderCard();
    expect(screen.getByRole("button", { name: /^save colors$/i })).not
      .toBeDisabled();
    // Danger Zone's Delete button is ALSO gated on the confirm text — assert
    // it's not owner-gated (the confirm-text gate still applies).
    const deleteBtn = screen.getByRole("button", { name: /delete account/i });
    expect(deleteBtn).toBeDisabled(); // confirm text empty — unrelated gate
    fireEvent.change(screen.getByPlaceholderText(/type "delete"/i), {
      target: { value: "DELETE" },
    });
    expect(screen.getByRole("button", { name: /delete account/i })).not
      .toBeDisabled();
  });

  it("passes disabled=false down to every owner-gated sub-card", async () => {
    await renderCard(true);
    expect(screen.getByTestId("card-visibility").dataset.disabled).toBe(
      "false",
    );
    expect(screen.getByTestId("card-features").dataset.disabled).toBe(
      "false",
    );
    expect(screen.getByTestId("card-sidebar-items").dataset.disabled).toBe(
      "false",
    );
    expect(screen.getByTestId("card-member-dashboard").dataset.disabled).toBe(
      "false",
    );
    // Member blocks (owner, 2026-08-08) is owner-gated exactly like its
    // siblings: hiddenMemberBlocks is OWNER-only server-side on both routes.
    expect(screen.getByTestId("card-member-blocks").dataset.disabled).toBe(
      "false",
    );
    expect(screen.getByTestId("card-member-blocks").dataset.inert).toBe(
      "true",
    );
  });
});

describe("BrandSettingsSections · manager (isOwner=false)", () => {
  it("Program Details disables every field + Save, shows Owner-only badge (prevents the cross-route partial save)", async () => {
    await renderCard(false);
    expect(screen.getByPlaceholderText("Acme Corp")).toBeDisabled();
    expect(screen.getByPlaceholderText("Jane Doe")).toBeDisabled();
    expect(screen.getByPlaceholderText("https://example.com")).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /save program details/i }),
    ).toBeDisabled();
    expect(screen.getAllByText(/owner only/i).length).toBeGreaterThan(0);
  });

  it("Program Details Save never fires ANY PATCH when force-clicked (no partial save)", async () => {
    await renderCard(false);
    fetchMock.mockClear();
    fireEvent.click(
      screen.getByRole("button", { name: /save program details/i }),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("Brand Colors disables its Save button", async () => {
    await renderCard(false);
    expect(screen.getByRole("button", { name: /^save colors$/i })).toBeDisabled();
  });

  it("Danger Zone disables Delete Account even with the confirm text typed", async () => {
    await renderCard(false);
    fireEvent.change(screen.getByPlaceholderText(/type "delete"/i), {
      target: { value: "DELETE" },
    });
    expect(screen.getByRole("button", { name: /delete account/i })).toBeDisabled();
  });

  it("passes disabled=true down to every owner-gated sub-card", async () => {
    await renderCard(false);
    expect(screen.getByTestId("card-visibility").dataset.disabled).toBe(
      "true",
    );
    expect(screen.getByTestId("card-features").dataset.disabled).toBe(
      "true",
    );
    expect(screen.getByTestId("card-sidebar-items").dataset.disabled).toBe(
      "true",
    );
    expect(screen.getByTestId("card-member-dashboard").dataset.disabled).toBe(
      "true",
    );
    // A MANAGER cannot change which blocks members see — hiddenMemberBlocks is
    // owner-only on both settings routes.
    expect(screen.getByTestId("card-member-blocks").dataset.disabled).toBe(
      "true",
    );
  });

  it("manager-OK cards (Payout Cycle, Post Approval, Member statuses) still render, unaffected", async () => {
    await renderCard(false);
    expect(screen.getByTestId("card-payout-cycle")).toBeTruthy();
    expect(screen.getByTestId("card-approval-mode")).toBeTruthy();
    expect(screen.getByTestId("card-member-statuses")).toBeTruthy();
  });
});

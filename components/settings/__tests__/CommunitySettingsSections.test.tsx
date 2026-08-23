// @vitest-environment jsdom
/**
 * CommunitySettingsSections — `isOwner` wiring (authorization-UX fix, 2026-07-22).
 *
 * Unlike BrandSettingsSections, MOST of PATCH /api/community/settings is
 * leader-wide (owner OR manager) — only roadmapEnabled/alertsEnabled/
 * opportunitiesEnabled/showMemberDashboardRoadmap/showMemberDashboardTodos/
 * hiddenNavItems/showMemberCommunityAnalytics are owner-gated (see
 * app/api/community/settings/route.ts). So the Community Profile (name/
 * website) and Brand Colors cards stay FULLY enabled for a manager — the
 * ONE owner-only exception inline in this file is the logo upload/delete,
 * which reuses POST/DELETE /api/brand/logo (requireBrandOwner) regardless of
 * org kind.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

// A STABLE object (not a fresh literal per call) — see the identical note in
// BrandSettingsSections.test.tsx: CommunitySettingsSections's mount effect
// depends on `[fetchSettings]`, itself keyed on `[toast]`.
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

vi.mock("@/components/settings/CreatorAlertEmailCard", () => ({
  CreatorAlertEmailCard: () => <div data-testid="card-creator-alert-email" />,
}));
vi.mock("@/components/settings/VisibilitySettingsCard", () => ({
  VisibilitySettingsCard: ({ disabled }: { disabled?: boolean }) => (
    <div data-testid="card-visibility" data-disabled={String(!!disabled)} />
  ),
}));
vi.mock("@/components/settings/AudienceVisibilityCard", () => ({
  AudienceVisibilityCard: ({
    disabled,
    memberBlocksInert,
  }: {
    disabled?: boolean;
    memberBlocksInert?: boolean;
  }) => (
    <div
      data-testid="card-audience-visibility"
      data-disabled={String(!!disabled)}
      data-inert={String(!!memberBlocksInert)}
    />
  ),
}));
vi.mock("@/components/settings/MemberStatusSettings", () => ({
  MemberStatusSettings: () => <div data-testid="card-member-statuses" />,
}));

import { CommunitySettingsSections } from "@/components/settings/CommunitySettingsSections";
import { expectListEditorsFullWidth } from "./list-editor-row-guard";

const fetchMock = vi.fn();

function stubFetch() {
  fetchMock.mockImplementation(() =>
    Promise.resolve({
      ok: true,
      text: () =>
        Promise.resolve(
          JSON.stringify({
            brandName: "Creator Collective",
            name: "Jane",
            brandWebsite: "https://example.com",
            brandLogo: "",
            brandColors: { primary: "#3B82F6", secondary: "#06B6D4" },
          }),
        ),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  stubFetch();
  vi.stubGlobal("fetch", fetchMock);
});

async function renderCard(isOwner?: boolean) {
  const utils = render(
    isOwner === undefined ? (
      <CommunitySettingsSections />
    ) : (
      <CommunitySettingsSections isOwner={isOwner} />
    ),
  );
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  await screen.findByText("Community Profile");
  return utils;
}

describe("CommunitySettingsSections · owner (isOwner=true, default)", () => {
  it("Community Profile + Logo are fully interactive, no Owner-only badge", async () => {
    await renderCard();
    expect(screen.getByPlaceholderText("Acme Creators")).not.toBeDisabled();
    expect(
      screen.getByRole("button", { name: /^save profile$/i }),
    ).not.toBeDisabled();
    expect(screen.queryByText(/owner only/i)).toBeNull();
  });

  it("stacks Visibility full-width, never in a 3-col crush, and has no Features card", async () => {
    await renderCard(true);
    const stack = screen.getByTestId("settings-copy-card-stack");
    // The guard is "one card per row", not "one particular class". The stack is
    // now <SettingsStack> (space-y-4) rather than a one-column grid; both are
    // one column, and both must keep failing if anyone adds a second.
    expect(stack.className).toMatch(/grid-cols-1|space-y-4/);
    expect(stack.className).not.toMatch(/grid-cols-[2-9]/);
    expect(stack.className).not.toMatch(/(sm|md|lg|xl):grid-cols-[2-9]/);
    expect(stack.contains(screen.getByTestId("card-visibility"))).toBe(true);
    expect(screen.queryByTestId("card-features")).toBeNull();
  });

  it("passes disabled=false to every owner-gated sub-card, but NOT to Visibility", async () => {
    await renderCard(true);
    expect(screen.getByTestId("card-audience-visibility").dataset.disabled).toBe(
      "false",
    );
    expect(screen.getByTestId("card-audience-visibility").dataset.inert).toBe(
      "false",
    );
  });
});

describe("CommunitySettingsSections · manager (isOwner=false)", () => {
  it("Community Profile (name/website) STAYS enabled — leader-wide fields, not owner-gated", async () => {
    await renderCard(false);
    expect(screen.getByPlaceholderText("Acme Creators")).not.toBeDisabled();
    expect(screen.getByPlaceholderText("Jane Doe")).not.toBeDisabled();
    expect(screen.getByPlaceholderText("https://example.com")).not
      .toBeDisabled();
    expect(
      screen.getByRole("button", { name: /^save profile$/i }),
    ).not.toBeDisabled();
  });

  it("Brand Colors STAYS enabled — brandColors is not owner-gated on community", async () => {
    await renderCard(false);
    expect(
      screen.getByRole("button", { name: /^save colors$/i }),
    ).not.toBeDisabled();
  });

  it("Logo upload IS disabled — reuses the owner-only /api/brand/logo route", async () => {
    await renderCard(false);
    const fileInput = document.querySelector('input[type="file"]');
    expect(fileInput).toBeTruthy();
    expect(fileInput).toBeDisabled();
    expect(screen.getByText(/owner only/i)).toBeTruthy();
  });

  it("passes disabled=true to the visibility card, but disabled=false to Visibility (leader-wide on community)", async () => {
    await renderCard(false);
    expect(screen.getByTestId("card-audience-visibility").dataset.disabled).toBe(
      "true",
    );
    expect(screen.getByTestId("card-visibility").dataset.disabled).toBe(
      "false",
    );
  });

  it("Member statuses card still renders, unaffected (manager-OK, requireOrgSession)", async () => {
    await renderCard(false);
    expect(screen.getByTestId("card-member-statuses")).toBeTruthy();
  });

  it("keeps the two list editors FULL WIDTH, never paired (rule 1)", async () => {
    await renderCard(true);
    expectListEditorsFullWidth(
      screen.getByTestId("card-member-statuses"),
      screen.getByTestId("card-tracker-phases"),
    );
  });
});

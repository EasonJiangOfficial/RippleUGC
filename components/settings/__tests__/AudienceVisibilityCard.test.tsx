// @vitest-environment jsdom
/**
 * AudienceVisibilityCard — one visibility card with Creators | Members tabs.
 *
 * Page-level Settings tabs (Creator / Community / Brand) stay on
 * app/settings/page.tsx. This is a SECOND tab bar inside Community/Brand.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

vi.mock("@/components/settings/SidebarItemsSettingsCard", () => ({
  SidebarItemsSettingsCard: ({ embedded }: { embedded?: boolean }) => (
    <div data-testid="card-sidebar-items" data-embedded={String(!!embedded)} />
  ),
}));
vi.mock("@/components/settings/MemberDashboardVisibilityCard", () => ({
  MemberDashboardVisibilityCard: ({ embedded }: { embedded?: boolean }) => (
    <div data-testid="card-member-dashboard" data-embedded={String(!!embedded)} />
  ),
}));
vi.mock("@/components/settings/MemberBlocksSettingsCard", () => ({
  MemberBlocksSettingsCard: ({
    embedded,
    inert,
  }: {
    embedded?: boolean;
    inert?: boolean;
  }) => (
    <div
      data-testid="card-member-blocks"
      data-embedded={String(!!embedded)}
      data-inert={String(!!inert)}
    />
  ),
}));

import { AudienceVisibilityCard } from "@/components/settings/AudienceVisibilityCard";
import { COMMUNITY_HIDEABLE_NAV_ITEMS } from "@/lib/org/hideable-nav-items";

function renderCard(memberBlocksInert = false) {
  return render(
    <AudienceVisibilityCard
      endpoint="/api/community/settings"
      items={COMMUNITY_HIDEABLE_NAV_ITEMS}
      memberBlocksInert={memberBlocksInert}
    />,
  );
}

describe("AudienceVisibilityCard · inner tabs", () => {
  it("starts on Creators and shows only the creator sidebar list", () => {
    renderCard();
    expect(screen.getByTestId("audience-visibility-card")).toBeTruthy();
    expect(screen.getByRole("tablist", { name: "Creator or member visibility" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Creators" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByTestId("card-sidebar-items").dataset.embedded).toBe("true");
    expect(screen.queryByTestId("card-member-dashboard")).toBeNull();
    expect(screen.queryByTestId("card-member-blocks")).toBeNull();
    expect(screen.queryByRole("tablist", { name: "Settings sections" })).toBeNull();
  });

  it("Members tab shows member dashboard + member blocks, not the creator list", () => {
    renderCard();
    fireEvent.click(screen.getByTestId("audience-tab-members"));
    expect(screen.getByTestId("audience-tab-members").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.queryByTestId("card-sidebar-items")).toBeNull();
    expect(screen.getByTestId("card-member-dashboard").dataset.embedded).toBe("true");
    expect(screen.getByTestId("card-member-blocks").dataset.embedded).toBe("true");
    expect(screen.getByTestId("card-member-blocks").dataset.inert).toBe("false");
  });

  it("passes memberBlocksInert through on the Members tab", () => {
    renderCard(true);
    fireEvent.click(screen.getByTestId("audience-tab-members"));
    expect(screen.getByTestId("card-member-blocks").dataset.inert).toBe("true");
  });

  it("copy never says one list applies to the sidebar and members", () => {
    renderCard();
    expect(screen.queryByText(/your sidebar and your members/i)).toBeNull();
    fireEvent.click(screen.getByTestId("audience-tab-members"));
    expect(screen.queryByText(/your sidebar and your members/i)).toBeNull();
  });
});

describe("AudienceVisibilityCard · sections no longer stack three cards", () => {
  it("Community and Brand mount the one card, not the three stacked cards", () => {
    const root = process.cwd();
    const community = readFileSync(
      join(root, "components/settings/CommunitySettingsSections.tsx"),
      "utf8",
    );
    const brand = readFileSync(
      join(root, "components/settings/BrandSettingsSections.tsx"),
      "utf8",
    );
    expect(community).toContain("AudienceVisibilityCard");
    expect(brand).toContain("AudienceVisibilityCard");
    expect(community).not.toContain("<SidebarItemsSettingsCard");
    expect(community).not.toContain("<MemberDashboardVisibilityCard");
    expect(community).not.toContain("<MemberBlocksSettingsCard");
    expect(brand).not.toContain("<SidebarItemsSettingsCard");
    expect(brand).not.toContain("<MemberDashboardVisibilityCard");
    expect(brand).not.toContain("<MemberBlocksSettingsCard");
  });
});

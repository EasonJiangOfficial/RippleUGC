// @vitest-environment jsdom
/**
 * SidebarItemsSettingsCard — Settings → Sidebar Items (leader-UX item 3).
 *
 * Modeled on features-settings-card-opportunities.test.tsx: GET-on-mount
 * hydrates from `hiddenNavItems`, one Toggle per hideable item with
 * checked=SHOWN (inverted vs. the stored "hidden" list), Save PATCHes the
 * currently-hidden set back.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

import { SidebarItemsSettingsCard } from "@/components/settings/SidebarItemsSettingsCard";
import {
  BRAND_HIDEABLE_NAV_ITEMS,
  COMMUNITY_HIDEABLE_NAV_ITEMS,
  STAFF_NAV_KEYS,
  withoutStaffNavItems,
} from "@/lib/org/hideable-nav-items";

const fetchMock = vi.fn();
const patchBodies: Record<string, unknown>[] = [];

function stubFetch(getPayload: Record<string, unknown>) {
  fetchMock.mockImplementation(
    (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        patchBodies.push(JSON.parse(String(init.body)));
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({ ...getPayload, ...JSON.parse(String(init.body)) }),
        });
      }
      return Promise.resolve({
        ok: true,
        text: () => Promise.resolve(JSON.stringify(getPayload)),
      });
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  patchBodies.length = 0;
  vi.stubGlobal("fetch", fetchMock);
});

describe("SidebarItemsSettingsCard · hydration", () => {
  it("renders one Toggle per BRAND hideable item, all checked (shown) by default", async () => {
    stubFetch({ hiddenNavItems: [] });
    render(
      <SidebarItemsSettingsCard
        endpoint="/api/brand/settings"
        items={BRAND_HIDEABLE_NAV_ITEMS}
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    for (const item of withoutStaffNavItems(BRAND_HIDEABLE_NAV_ITEMS)) {
      const toggle = await screen.findByTestId(`sidebar-item-${item.key}-toggle`);
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    }
    for (const key of STAFF_NAV_KEYS) {
      expect(screen.queryByTestId(`sidebar-item-${key}-toggle`)).toBeNull();
    }
  });

  it("a hidden key from the fetched hiddenNavItems renders its toggle UNCHECKED", async () => {
    stubFetch({ hiddenNavItems: ["course", "vas"] });
    render(
      <SidebarItemsSettingsCard
        endpoint="/api/brand/settings"
        items={BRAND_HIDEABLE_NAV_ITEMS}
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(
      (await screen.findByTestId("sidebar-item-course-toggle")).getAttribute(
        "aria-checked",
      ),
    ).toBe("false");
    expect(screen.queryByTestId("sidebar-item-vas-toggle")).toBeNull();
    expect(screen.queryByTestId("sidebar-item-team-toggle")).toBeNull();
    expect(screen.queryByTestId("sidebar-item-editors-toggle")).toBeNull();
  });

  it("renders the COMMUNITY item set (Leaderboard instead of Creator Payments)", async () => {
    stubFetch({ hiddenNavItems: [] });
    render(
      <SidebarItemsSettingsCard
        endpoint="/api/community/settings"
        items={COMMUNITY_HIDEABLE_NAV_ITEMS}
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(await screen.findByTestId("sidebar-item-leaderboard-toggle")).toBeTruthy();
    expect(await screen.findByTestId("sidebar-item-course-toggle")).toBeTruthy();
    expect(await screen.findByTestId("sidebar-item-resources-toggle")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-item-opportunities-toggle")).toBeNull();
    expect(screen.queryByTestId("sidebar-item-roadmap-toggle")).toBeNull();
    expect(screen.queryByTestId("sidebar-item-alerts-toggle")).toBeNull();
    expect(screen.queryByTestId("sidebar-item-payments-toggle")).toBeNull();
    for (const key of STAFF_NAV_KEYS) {
      expect(screen.queryByTestId(`sidebar-item-${key}-toggle`)).toBeNull();
    }
    expect(screen.getByText(/your creator sidebar/i)).toBeTruthy();
    expect(screen.queryByText(/and your members/i)).toBeNull();
    expect(screen.queryByText(/settings always stay visible/i)).toBeNull();
  });
});

describe("SidebarItemsSettingsCard · save", () => {
  it("toggling an item OFF then saving PATCHes it into hiddenNavItems", async () => {
    stubFetch({ hiddenNavItems: [] });
    render(
      <SidebarItemsSettingsCard
        endpoint="/api/brand/settings"
        items={BRAND_HIDEABLE_NAV_ITEMS}
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    fireEvent.click(await screen.findByTestId("sidebar-item-course-toggle"));
    fireEvent.click(screen.getByRole("button", { name: /save sidebar items/i }));

    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(patchBodies[0].hiddenNavItems).toEqual(["course"]);
  });

  it("re-toggling a hidden item back ON removes it from the PATCH payload", async () => {
    stubFetch({ hiddenNavItems: ["course"] });
    render(
      <SidebarItemsSettingsCard
        endpoint="/api/brand/settings"
        items={BRAND_HIDEABLE_NAV_ITEMS}
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    fireEvent.click(await screen.findByTestId("sidebar-item-course-toggle"));
    fireEvent.click(screen.getByRole("button", { name: /save sidebar items/i }));

    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(patchBodies[0].hiddenNavItems).toEqual([]);
  });
});

describe("SidebarItemsSettingsCard · disabled (owner-only, authorization-UX fix 2026-07-22)", () => {
  // hiddenNavItems is OWNER-only server-side on BOTH surfaces (the whole
  // brand route, and the community route's explicit owner-only allowlist).
  it("owner (default): every toggle + Save enabled, no badge", async () => {
    stubFetch({ hiddenNavItems: [] });
    render(
      <SidebarItemsSettingsCard
        endpoint="/api/brand/settings"
        items={BRAND_HIDEABLE_NAV_ITEMS}
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const toggle = await screen.findByTestId(
      `sidebar-item-${BRAND_HIDEABLE_NAV_ITEMS[0].key}-toggle`,
    );
    expect(toggle).not.toHaveAttribute("disabled");
    expect(screen.getByRole("button", { name: /save sidebar items/i })).not
      .toBeDisabled();
    expect(screen.queryByText(/owner only/i)).toBeNull();
  });

  it("manager (disabled): every toggle + Save disabled, badge shown", async () => {
    stubFetch({ hiddenNavItems: [] });
    render(
      <SidebarItemsSettingsCard
        endpoint="/api/brand/settings"
        items={BRAND_HIDEABLE_NAV_ITEMS}
        disabled
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    for (const item of withoutStaffNavItems(BRAND_HIDEABLE_NAV_ITEMS)) {
      expect(
        await screen.findByTestId(`sidebar-item-${item.key}-toggle`),
      ).toBeDisabled();
    }
    expect(screen.getByRole("button", { name: /save sidebar items/i })).toBeDisabled();
    expect(screen.getByText(/owner only/i)).toBeTruthy();
  });

  it("manager: never issues a PATCH even if Save is force-clicked", async () => {
    stubFetch({ hiddenNavItems: [] });
    render(
      <SidebarItemsSettingsCard
        endpoint="/api/community/settings"
        items={COMMUNITY_HIDEABLE_NAV_ITEMS}
        disabled
      />,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    fetchMock.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /save sidebar items/i }));
    await new Promise((r) => setTimeout(r, 0));
    expect(patchBodies.length).toBe(0);
  });
});

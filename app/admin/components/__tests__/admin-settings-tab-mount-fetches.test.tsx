// @vitest-environment jsdom
/**
 * AdminSettingsTab — WHAT THE SETTINGS TAB ASKS THE NETWORK FOR ON MOUNT.
 *
 * ═══ WHY THIS FILE EXISTS ══════════════════════════════════════════════════
 * `DiscordTrendingFeedSettings` used to take a `lazy` prop so that embedding it
 * here added no mount-time request. The prop existed ONLY to keep three sibling
 * suites' shared `fetch` mocks quiet, and it cost the product: the owner opened
 * Settings, saw the kill switch and nothing else, and reported twice that he
 * could not choose a channel. He was scrolling past a "Load settings" button he
 * should never have needed.
 *
 * The prop is gone. The three sibling suites now stub the unrelated child out
 * (each of them asserts on ITS OWN card's requests), and the concern their
 * `fetch` counts INCIDENTALLY protected — "the settings tab does not stampede
 * the network on load" — is asserted HERE, on purpose and by name, against the
 * REAL card. That is strictly stronger than what `lazy` bought: this suite
 * fails if any future card adds a second mount-time request, which a
 * `toHaveBeenCalledTimes(1)` in a brand-billing test never would have caught.
 */
import { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import type { SiteSettingsData } from "@/app/admin/components/AdminUI";

vi.mock("framer-motion", () => ({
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
  AnimatePresence: ({ children }: { children?: ReactNode }) => children,
}));

import AdminSettingsTab from "@/app/admin/components/AdminSettingsTab";
import { closeOptions, openOptions } from "@/__tests__/helpers/select-field";

/** The ONE request the Settings tab is allowed to make on mount today. */
const TRENDING_FEED_URL = "/api/admin/discord-trending-feed";

function baseForm(): SiteSettingsData {
  return {
    prePostScrollMin: 5,
    postPostScrollMin: 5,
    maxFreeRefreshes: 3,
    maxProRefreshes: 10,
    maxMaxRefreshes: 20,
    proMonthlyEditLimit: 7,
    maxMonthlyEditLimit: 11,
    viewFreezeDays: 30,
    cyclePayoutMode: "CYCLE_ONLY",
    maturityWindowDays: 14,
    maintenanceMode: false,
    stripeConnectEnabled: true,
    wiseAutoBatchEnabled: true,
    wiseAllSendsEnabled: false,
    paypalAllSendsEnabled: true,
    trendingDropsEnabled: false,
    payoutLaunchAllowlist: [],
    inspirationAutoRefresh: true,
    inspirationRefreshHour: 4,
    inspirationMaxScrapePerRun: 50,
    autoRefreshEnabled: true,
    autoRefreshHour: 4,
    refreshOrchestratorHour: 4,
    opsAlertEmails: null,
    brandSeatPriceUsd: 49,
    brandCalendlyUrl: null,
    partnerCallBookingUrl: null,
  };
}

function renderTab() {
  return render(
    <AdminSettingsTab
      settingsForm={baseForm()}
      saving={false}
      saveSuccess={false}
      onSetSettingsForm={vi.fn()}
      onSaveSettings={() => {}}
    />,
  );
}

function stubFetch(payload: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => payload,
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminSettingsTab — mount-time network footprint", () => {
  it("makes EXACTLY ONE request on mount, and it is the trending-feed GET", async () => {
    const fetchMock = stubFetch({ connected: false, channels: [], config: null });

    renderTab();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(TRENDING_FEED_URL);

    // Nothing else may join it later in the same tick sequence.
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("never fetches the brand list on mount (the send-invoice card stays lazy)", async () => {
    const fetchMock = stubFetch({ connected: false, channels: [], config: null });

    renderTab();

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls).not.toContain("/api/admin/brand-billing");
  });

  it("renders the trending-feed channel picker WITHOUT a click, and offers no 'Load settings' button", async () => {
    stubFetch({
      connected: true,
      channels: [{ id: "1538103069068501122", name: "editor-chats" }],
      config: null,
    });

    renderTab();

    // The picker itself, not an affordance that would produce it.
    expect(await screen.findByText("Cadence")).toBeInTheDocument();
    // The channel list is in the standard dropdown (owner 2026-10-29: "the ui
    // need to match"), whose options mount when it opens.
    openOptions(await screen.findByRole("combobox", { name: "Channel" }));
    expect(await screen.findByRole("option", { name: "#editor-chats" })).toBeInTheDocument();
    closeOptions();
    expect(screen.queryByRole("button", { name: /load settings/i })).toBeNull();
  });
});

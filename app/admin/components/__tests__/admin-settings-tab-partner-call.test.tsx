// @vitest-environment jsdom
/**
 * app/admin/components/__tests__/admin-settings-tab-partner-call.test.tsx
 *
 * ⛔ SPEC CHANGE 2026-10-22 (review UI-3). This file used to pin the admin
 * editor for the CREATOR PARTNER-CALL booking link. That call attached a
 * boosted deal's partner accounts; boosted posting ended (owner, 2026-10-21:
 * "boosted posting no longer exists") and /api/creator/partner-call is 410 on
 * every verb, so the editor is gone from Settings. What is pinned now: it does
 * not render, and the brand Calendly editor it sat beside is untouched.
 */
import React, { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import type { SiteSettingsData } from "@/app/admin/components/AdminUI";

// Same framer-motion stand-in the sibling admin-settings suites use.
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
  // AdminSettingsTab now mounts a local ToastProvider/ToastWrapper (the
  // Discord platform trending-feed card), whose ToastContainer imports
  // AnimatePresence directly — a plain passthrough is all this suite needs.
  AnimatePresence: ({ children }: { children?: ReactNode }) => children,
}));

/**
 * The Discord platform trending-feed card fetches its OWN config on mount.
 *
 * It used to take a `lazy` prop purely so it would not, which degraded the
 * product to suit this shared `fetch` mock: the owner opened Settings, saw only
 * the kill switch, and had to find a "Load settings" button to pick a channel.
 * The prop is gone; the card loads like every other setting.
 *
 * Stubbing the unrelated child here is the PRECISE fix, not a loosened
 * assertion: this suite reads `fetchMock.mock.calls[0]` expecting the PARTNER
 * CALL field's own PATCH, and a sibling card's request is noise to that. The
 * tab's real mount-time network footprint is not dropped — it is pinned
 * explicitly, and more strictly than before, by
 * `admin-settings-tab-mount-fetches.test.tsx`.
 */
vi.mock("@/components/alerts/DiscordTrendingFeedSettings", () => ({
  DiscordTrendingFeedSettings: () => (
    <div data-testid="discord-trending-feed-settings" />
  ),
}));

import AdminSettingsTab from "@/app/admin/components/AdminSettingsTab";

const SEEDED = "https://calendly.com/swello-ai/onboarding";

function baseForm(overrides: Partial<SiteSettingsData> = {}): SiteSettingsData {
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
    brandCalendlyUrl: "https://calendly.com/brand-demo",
    partnerCallBookingUrl: SEEDED,
    ...overrides,
  };
}

function renderTab(form: SiteSettingsData, onSetSettingsForm = vi.fn()) {
  render(
    <AdminSettingsTab
      settingsForm={form}
      saving={false}
      saveSuccess={false}
      onSetSettingsForm={onSetSettingsForm}
      onSaveSettings={() => {}}
    />,
  );
  return { onSetSettingsForm };
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the partner-call link is gone from admin Settings", () => {
  it("renders no Creator onboarding group and no partner-call control, even with a saved link", () => {
    renderTab(baseForm());
    expect(screen.queryByText("Creator onboarding")).toBeNull();
    expect(screen.queryByText("Partner call booking link")).toBeNull();
    expect(screen.queryByRole("button", { name: /partner call booking link/i })).toBeNull();
    expect(screen.queryByText(SEEDED)).toBeNull();
  });

  it("keeps the brand billing group and its Calendly link", () => {
    renderTab(baseForm());
    expect(screen.getByText("Brand billing defaults")).toBeInTheDocument();
    expect(screen.getByText("https://calendly.com/brand-demo")).toBeInTheDocument();
  });
});

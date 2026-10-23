// @vitest-environment jsdom
/**
 * AdminSettingsTab — Discord trending-drops PLATFORM kill switch
 * (trendingDropsEnabled). U6 of tmp/PLAN-discord-trending-drops.md, plan §7,
 * §9.2. Mirrors the Wise/PayPal emergency-stop toggle tests exactly: pure
 * render + onChange wiring assertions (no DB, RTL is the proof).
 */
import { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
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
  // AdminSettingsTab now mounts a local ToastProvider/ToastWrapper (the
  // Discord platform trending-feed card), whose ToastContainer imports
  // AnimatePresence directly — a plain passthrough is all this suite needs.
  AnimatePresence: ({ children }: { children?: ReactNode }) => children,
}));

import AdminSettingsTab from "@/app/admin/components/AdminSettingsTab";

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
    payoutLaunchAllowlist: [],
    paypalAllSendsEnabled: true,
    // Schema default (@default(false)) — off until an admin opts in.
    trendingDropsEnabled: false,
    inspirationAutoRefresh: true,
    inspirationRefreshHour: 4,
    inspirationMaxScrapePerRun: 50,
    autoRefreshEnabled: true,
    autoRefreshHour: 4,
    refreshOrchestratorHour: 4,
    opsAlertEmails: null,
    brandSeatPriceUsd: 49,
    brandCalendlyUrl: null,
    partnerCallBookingUrl: "https://calendly.com/swello-ai/onboarding",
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
  vi.restoreAllMocks();
});

describe("AdminSettingsTab — Discord trending-drops kill switch", () => {
  it("renders the toggle with truthful OFF copy at the schema default (false)", () => {
    renderTab(baseForm({ trendingDropsEnabled: false }));
    expect(screen.getByText("Discord trending drops")).toBeTruthy();
    const toggle = screen.getByRole("switch", { name: /trending drops/i });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("renders the toggle with truthful ON copy once an admin has opted in", () => {
    renderTab(baseForm({ trendingDropsEnabled: true }));
    const toggle = screen.getByRole("switch", { name: /trending drops/i });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  it("flips OFF -> ON through onChange wiring", () => {
    const { onSetSettingsForm } = renderTab(baseForm({ trendingDropsEnabled: false }));
    const toggle = screen.getByRole("switch", { name: /trending drops/i });
    toggle.click();
    expect(onSetSettingsForm).toHaveBeenCalledWith(
      expect.objectContaining({ trendingDropsEnabled: true }),
    );
  });

  it("flips ON -> OFF through onChange wiring", () => {
    const { onSetSettingsForm } = renderTab(baseForm({ trendingDropsEnabled: true }));
    const toggle = screen.getByRole("switch", { name: /trending drops/i });
    toggle.click();
    expect(onSetSettingsForm).toHaveBeenCalledWith(
      expect.objectContaining({ trendingDropsEnabled: false }),
    );
  });
});

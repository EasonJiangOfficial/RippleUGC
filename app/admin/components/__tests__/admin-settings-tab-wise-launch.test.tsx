// @vitest-environment jsdom
/**
 * AdminSettingsTab — Wise payouts launch-gate controls (wave-2.5 item 7).
 *
 * Pins the three admin-operable launch controls the Wise-launch rename added:
 *   - `wiseAutoBatchEnabled` toggle — the AUTOMATIC batch lane, truthful ON/OFF copy.
 *   - `wiseAllSendsEnabled` toggle — the GLOBAL emergency stop, truthful ON/OFF copy.
 *   - `payoutLaunchAllowlist` editor — a comma-separated brand-id list parsed to a
 *     trimmed, empty-filtered array (server re-canonicalizes/de-dupes on write).
 * These are pure render + onChange wiring assertions (no DB, RTL is the proof).
 */
import { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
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
    // Sibling of brandCalendlyUrl, seeded not null: the creator PARTNER CALL
    // booking link (owner 2026-08-08). Different meeting, different audience.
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

describe("AdminSettingsTab — Wise launch-gate controls", () => {
  it("renders the auto-batch toggle with truthful ON copy", () => {
    renderTab(baseForm({ wiseAutoBatchEnabled: true }));
    expect(screen.getByText("Automatic Wise batch payouts")).toBeTruthy();
    expect(
      screen.getByText(/pays eligible creators from the brand's own Wise balance/i),
    ).toBeTruthy();
  });

  it("renders the auto-batch toggle with truthful OFF copy", () => {
    renderTab(baseForm({ wiseAutoBatchEnabled: false }));
    expect(
      screen.getByText(/new Wise-routed cycles fall back to the manual/i),
    ).toBeTruthy();
  });

  it("renders the emergency-stop toggle with truthful OFF copy (fail-closed default)", () => {
    renderTab(baseForm({ wiseAllSendsEnabled: false }));
    expect(screen.getByText("Allow Wise sends (emergency stop)")).toBeTruthy();
    expect(
      screen.getByText(/EVERY Wise send is halted right now, including manual Pay Now/i),
    ).toBeTruthy();
  });

  it("renders the emergency-stop toggle with truthful ON copy", () => {
    renderTab(baseForm({ wiseAllSendsEnabled: true }));
    expect(
      screen.getByText(/FINAL gate checked immediately before every transfer create and fund/i),
    ).toBeTruthy();
  });

  it("renders the allowlist editor joined from the stored array", () => {
    renderTab(baseForm({ payoutLaunchAllowlist: ["brand-a", "brand-b"] }));
    const input = screen.getByPlaceholderText(
      "brand_abc123, brand_def456",
    ) as HTMLInputElement;
    expect(input.value).toBe("brand-a, brand-b");
  });

  it("parses the allowlist input into a trimmed, empty-filtered array on edit", () => {
    const { onSetSettingsForm } = renderTab(baseForm());
    const input = screen.getByPlaceholderText("brand_abc123, brand_def456");
    fireEvent.change(input, {
      target: { value: " brand-x , brand-y , , brand-z " },
    });
    expect(onSetSettingsForm).toHaveBeenCalledWith(
      expect.objectContaining({
        payoutLaunchAllowlist: ["brand-x", "brand-y", "brand-z"],
      }),
    );
  });

  it("labels the allowlist as an OPTIONAL restriction and states empty = all brands", () => {
    // Owner decision (2026-07-22): empty allowlist = ALL brands allowed; the list is only
    // a canary restriction. The field label + hint must say so truthfully (no "nobody").
    renderTab(baseForm({ payoutLaunchAllowlist: [] }));
    expect(
      screen.getByText(/restrict Wise to specific brand IDs/i),
    ).toBeTruthy();
    expect(
      screen.getByText(/the two switches above are the only gate/i),
    ).toBeTruthy();
    // The old fail-closed "nobody is launched" copy must be gone.
    expect(screen.queryByText(/nobody is launched/i)).toBeNull();
  });
});

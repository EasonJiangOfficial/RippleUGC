// @vitest-environment jsdom
/**
 * AdminSettingsTab — PayPal emergency-stop admin toggle (paypalAllSendsEnabled).
 *
 * The PayPal kill switch (SiteSettings.paypalAllSendsEnabled) existed in code
 * (schema + PATCH /api/admin/settings + getPayPalAllSendsEnabled) with NO way
 * for an operator to flip it — a kill switch nobody can reach isn't a kill
 * switch. This mirrors the Wise emergency-stop toggle's test coverage
 * (admin-settings-tab-wise-launch.test.tsx) exactly: pure render + onChange
 * wiring assertions (no DB, RTL is the proof).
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
    // Schema default (@default(true)) — PayPal sends are ALLOWED unless an
    // operator has explicitly pulled the brake.
    paypalAllSendsEnabled: true,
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

describe("AdminSettingsTab — PayPal emergency-stop toggle", () => {
  it("renders the toggle with truthful ON copy at the schema default (true)", () => {
    renderTab(baseForm({ paypalAllSendsEnabled: true }));
    expect(screen.getByText("Allow PayPal sends (emergency stop)")).toBeTruthy();
    expect(
      screen.getByText(/PayPal sends are permitted\. This is the FINAL gate/i),
    ).toBeTruthy();
  });

  it("renders the toggle with truthful OFF copy when the brake is pulled", () => {
    renderTab(baseForm({ paypalAllSendsEnabled: false }));
    expect(
      screen.getByText(
        /EVERY brand-credentialed PayPal send is halted right now, including manual Pay Now/i,
      ),
    ).toBeTruthy();
  });

  it("flips ON → OFF through onChange wiring, mirroring the Wise toggle's contract", () => {
    const { onSetSettingsForm } = renderTab(
      baseForm({ paypalAllSendsEnabled: true }),
    );
    // The switch is inside a <label>, so its accessible name is the label's
    // FULL text content (visible label + description) — match a substring
    // via regex rather than the exact label string.
    const toggle = screen.getByRole("switch", {
      name: /Allow PayPal sends \(emergency stop\)/,
    });
    toggle.click();
    expect(onSetSettingsForm).toHaveBeenCalledWith(
      expect.objectContaining({ paypalAllSendsEnabled: false }),
    );
  });

  it("flips OFF → ON through onChange wiring", () => {
    const { onSetSettingsForm } = renderTab(
      baseForm({ paypalAllSendsEnabled: false }),
    );
    // The switch is inside a <label>, so its accessible name is the label's
    // FULL text content (visible label + description) — match a substring
    // via regex rather than the exact label string.
    const toggle = screen.getByRole("switch", {
      name: /Allow PayPal sends \(emergency stop\)/,
    });
    toggle.click();
    expect(onSetSettingsForm).toHaveBeenCalledWith(
      expect.objectContaining({ paypalAllSendsEnabled: true }),
    );
  });

  it("renders both the Wise and PayPal emergency stops in the same tab, together", () => {
    // The whole point: an operator stopping payouts during an incident must find
    // both rails in the same place, not hunt for a second page.
    renderTab(baseForm({ wiseAllSendsEnabled: true, paypalAllSendsEnabled: true }));
    expect(screen.getByText("Allow Wise sends (emergency stop)")).toBeTruthy();
    expect(screen.getByText("Allow PayPal sends (emergency stop)")).toBeTruthy();
  });

  it("does NOT gate the toggle behind the (unrelated) Wise launch allowlist", () => {
    // The PayPal switch is independent of Wise's per-brand allowlist — it must
    // render/operate the same regardless of that field's contents.
    renderTab(
      baseForm({
        payoutLaunchAllowlist: ["brand-a"],
        paypalAllSendsEnabled: true,
      }),
    );
    expect(screen.getByText("Allow PayPal sends (emergency stop)")).toBeTruthy();
  });
});

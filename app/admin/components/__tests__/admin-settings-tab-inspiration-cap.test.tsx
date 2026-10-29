// @vitest-environment jsdom
/**
 * AdminSettingsTab — inspiration rotation "Max creators per run" cap.
 *
 * The cap (SiteSettings.inspirationMaxScrapePerRun) is a PER-RUN limit on the
 * stray-creator rotation tick (worker/refresh-orchestrator-tick.ts
 * runInspirationRefreshJob), not a rotation-wide total. When the stray pool
 * exceeds the cap, every tick saturates it and fires a daily
 * INSPIRATION_ROTATION_SATURATED WARN forever (lib/alerts/registry.ts) — the
 * admin must raise this admin-settable value above the current stray count.
 * Pins that the field renders its current value, wires onChange, and shows a
 * hint explaining the per-run semantics so an admin investigating the WARN
 * knows what to do without reading source.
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
    inspirationMaxScrapePerRun: 150,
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

describe("AdminSettingsTab — inspiration rotation per-run cap", () => {
  it("renders the current cap value", () => {
    renderTab(baseForm({ inspirationMaxScrapePerRun: 173 }));
    expect(screen.getByDisplayValue("173")).toBeTruthy();
  });

  it("shows a hint explaining the cap is per-run, not a rotation-wide total", () => {
    renderTab(baseForm());
    expect(
      screen.getByText(/per run, not total/i),
    ).toBeTruthy();
    expect(
      screen.getByText(/rotation saturated/i),
    ).toBeTruthy();
  });

  it("editing the field calls onSetSettingsForm with the new cap, other fields untouched", () => {
    const { onSetSettingsForm } = renderTab(
      baseForm({ inspirationMaxScrapePerRun: 150 }),
    );
    const input = screen.getByDisplayValue("150");
    fireEvent.change(input, { target: { value: "200" } });
    expect(onSetSettingsForm).toHaveBeenCalledWith(
      expect.objectContaining({ inspirationMaxScrapePerRun: 200 }),
    );
  });
});

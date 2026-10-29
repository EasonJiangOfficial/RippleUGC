// @vitest-environment jsdom
/**
 * AdminSettingsTab: monthly included edits for the editing plans.
 * Empty = null (Unlimited), 0 = none included, anything else is the count.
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

describe("AdminSettingsTab: Pro / Max edits a month", () => {
  it("shows both limits", () => {
    renderTab(baseForm({ proMonthlyEditLimit: 7, maxMonthlyEditLimit: 11 }));
    expect(screen.getByLabelText("Pro edits a month")).toHaveValue(7);
    expect(screen.getByLabelText("Max edits a month")).toHaveValue(11);
  });

  it("null shows empty with the Unlimited placeholder, and 0 shows 0", () => {
    renderTab(baseForm({ proMonthlyEditLimit: null, maxMonthlyEditLimit: 0 }));
    const pro = screen.getByLabelText("Pro edits a month");
    expect(pro).toHaveValue(null);
    expect(pro).toHaveAttribute("placeholder", "Unlimited");
    expect(screen.getByLabelText("Max edits a month")).toHaveValue(0);
  });

  it("clearing the box saves null, typing 0 saves 0, typing 9 saves 9", () => {
    const { onSetSettingsForm } = renderTab(baseForm());
    fireEvent.change(screen.getByLabelText("Pro edits a month"), { target: { value: "" } });
    expect(onSetSettingsForm).toHaveBeenLastCalledWith(
      expect.objectContaining({ proMonthlyEditLimit: null, maxMonthlyEditLimit: 11 }),
    );
    const max = screen.getByLabelText("Max edits a month");
    fireEvent.change(max, { target: { value: "0" } });
    expect(onSetSettingsForm).toHaveBeenLastCalledWith(
      expect.objectContaining({ maxMonthlyEditLimit: 0, proMonthlyEditLimit: 7 }),
    );
    fireEvent.change(max, { target: { value: "9" } });
    expect(onSetSettingsForm).toHaveBeenLastCalledWith(
      expect.objectContaining({ maxMonthlyEditLimit: 9 }),
    );
  });
});

// @vitest-environment jsdom
/**
 * AdminSettingsTab — AI connector (Claude / ChatGPT) mode select
 * (SiteSettings.mcpConnectorMode, docs/plans/mcp-connector-spec.md §6.5).
 * Modelled on the trending-drops kill-switch test: pure render + onChange
 * wiring (no DB, RTL is the proof). The page's Save PATCHes the whole form,
 * so the field rides /api/admin/settings with every other setting.
 */
import { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import type { SiteSettingsData } from "@/app/admin/components/AdminUI";
import { pickOption, selectedText } from "@/__tests__/helpers/select-field";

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

const LABEL = "AI connector (Claude / ChatGPT)";

describe("AdminSettingsTab — AI connector mode", () => {
  it("hides the select when the field is absent (no settings.security grant, SR-44)", () => {
    renderTab(baseForm());
    expect(screen.queryByLabelText(LABEL)).toBeNull();
  });

  it("shows Off when the stored mode is OFF", () => {
    renderTab(baseForm({ mcpConnectorMode: "OFF" }));
    expect(selectedText(screen.getByLabelText(LABEL))).toBe("Off");
  });

  it.each([
    ["ADMIN", "Admins only"],
    ["ALL", "Everyone"],
  ] as const)("shows %s as %s", (mode, text) => {
    renderTab(baseForm({ mcpConnectorMode: mode }));
    expect(selectedText(screen.getByLabelText(LABEL))).toBe(text);
  });

  it.each([
    ["Admins only", "ADMIN"],
    ["Everyone", "ALL"],
  ] as const)("picking %s stages mcpConnectorMode %s", async (text, mode) => {
    const { onSetSettingsForm } = renderTab(baseForm({ mcpConnectorMode: "OFF" }));
    await pickOption(screen.getByLabelText(LABEL), text);
    expect(onSetSettingsForm).toHaveBeenCalledWith(expect.objectContaining({ mcpConnectorMode: mode }));
  });

  it("picking Off stages OFF", async () => {
    const { onSetSettingsForm } = renderTab(baseForm({ mcpConnectorMode: "ALL" }));
    await pickOption(screen.getByLabelText(LABEL), "Off");
    expect(onSetSettingsForm).toHaveBeenCalledWith(expect.objectContaining({ mcpConnectorMode: "OFF" }));
  });
});

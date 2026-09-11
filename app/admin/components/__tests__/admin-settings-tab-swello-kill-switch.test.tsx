// @vitest-environment jsdom
/**
 * ⛳ THE SWELLO KILL SWITCH ON THE ADMIN DASHBOARD.
 *
 * Owner 2026-09-11: *"have a kill switch on admin dashboard not set as an
 * env"*, after *"Why did you put an ENV for Swello? No just get rid of that."*
 * Five `SWELLO_*_ENABLED` env toggles became one `SiteSettings.swelloEnabled`
 * an operator flips here. Mirrors the Wise/PayPal/trending-drops emergency-stop
 * toggle tests: pure render + onChange wiring, RTL is the proof.
 *
 * The asymmetry is the interesting part and is pinned below. OFF is ONE CLICK —
 * the moment you want to stop a partner integration is the moment you cannot
 * afford a confirm dialog. ON asks first, and the question names what starts:
 * publishing creators' videos through Swello and debiting their credits.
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
    swelloEnabled: false,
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

describe("AdminSettingsTab — Swello kill switch", () => {
  it("renders the toggle OFF at the schema default (false)", () => {
    renderTab(baseForm({ swelloEnabled: false }));
    expect(screen.getByText("Swello publishing")).toBeTruthy();
    const toggle = screen.getByRole("switch", { name: /enable swello/i });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("renders the toggle ON once an operator has turned it on", () => {
    renderTab(baseForm({ swelloEnabled: true }));
    const toggle = screen.getByRole("switch", { name: /enable swello/i });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  it("turning it OFF is one click — no confirmation stands between an operator and the brake", () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { onSetSettingsForm } = renderTab(baseForm({ swelloEnabled: true }));
    screen.getByRole("switch", { name: /enable swello/i }).click();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(onSetSettingsForm).toHaveBeenCalledWith(
      expect.objectContaining({ swelloEnabled: false }),
    );
  });

  it("turning it ON asks first, and names what starts", () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { onSetSettingsForm } = renderTab(baseForm({ swelloEnabled: false }));
    screen.getByRole("switch", { name: /enable swello/i }).click();
    expect(confirmSpy).toHaveBeenCalledOnce();
    const asked = String(confirmSpy.mock.calls[0][0]);
    expect(asked).toMatch(/publish/i);
    expect(asked).toMatch(/credits/i);
    expect(onSetSettingsForm).toHaveBeenCalledWith(
      expect.objectContaining({ swelloEnabled: true }),
    );
  });

  it("declining the confirmation changes nothing at all", () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const { onSetSettingsForm } = renderTab(baseForm({ swelloEnabled: false }));
    screen.getByRole("switch", { name: /enable swello/i }).click();
    expect(onSetSettingsForm).not.toHaveBeenCalled();
  });

  it("never renders the Swello API key — it is a credential and lives in the environment", () => {
    renderTab(baseForm({ swelloEnabled: true }));
    expect(document.body.textContent).not.toMatch(/SWELLO_API_KEY/);
    expect(screen.queryByLabelText(/api key/i)).toBeNull();
    expect(document.body.textContent).toMatch(/never shown or stored here/i);
  });
});

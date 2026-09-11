// @vitest-environment jsdom
/**
 * app/admin/components/__tests__/admin-settings-tab-partner-call.test.tsx
 *
 * The admin editor for the CREATOR PARTNER-CALL booking link.
 *
 * WHY IT IS ITS OWN GROUP AND ITS OWN TEST FILE: the tree already has a
 * `brandCalendlyUrl` editor sitting in "Brand billing defaults". These are two
 * different meetings for two different audiences, and the failure mode of
 * merging them is a paying creator being dropped into a brand sales funnel.
 * Keeping them visually and structurally separate is the point, so the test
 * asserts they are BOTH present and independently editable.
 *
 * The other property pinned here is the kill-switch semantics: clearing the
 * field must be possible, must PATCH `null` (not ""), and must tell the admin
 * that clearing DISABLES the step rather than stranding creators behind it.
 */
import React, { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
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
    viewFreezeDays: 30,
    cyclePayoutMode: "CYCLE_ONLY",
    maturityWindowDays: 14,
    maintenanceMode: false,
    stripeConnectEnabled: true,
    wiseAutoBatchEnabled: true,
    wiseAllSendsEnabled: false,
    paypalAllSendsEnabled: true,
    trendingDropsEnabled: false,
    swelloEnabled: false,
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

describe("the partner-call link is its OWN setting, beside the brand one", () => {
  it("renders both groups, with both values visible and distinct", () => {
    renderTab(baseForm());
    expect(screen.getByText("Creator onboarding")).toBeInTheDocument();
    expect(screen.getByText("Brand billing defaults")).toBeInTheDocument();
    expect(screen.getByText(SEEDED)).toBeInTheDocument();
    expect(screen.getByText("https://calendly.com/brand-demo")).toBeInTheDocument();
  });

  it("says which audience it is for, so the two are not confused", () => {
    renderTab(baseForm());
    expect(screen.getByText(/Not the brand demo link/i)).toBeInTheDocument();
  });

  it("has its OWN edit control, separate from the Calendly one", () => {
    renderTab(baseForm());
    expect(
      screen.getByRole("button", { name: "Edit partner call booking link" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Edit Calendly URL" }),
    ).toBeInTheDocument();
  });
});

describe("saving", () => {
  it("PATCHes ONLY partnerCallBookingUrl and updates the parent form", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    const { onSetSettingsForm } = renderTab(baseForm());

    fireEvent.click(screen.getByRole("button", { name: "Edit partner call booking link" }));
    fireEvent.change(screen.getByPlaceholderText("https://calendar.app.google/..."), {
      target: { value: "https://calendly.com/ripple/partner" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save partner call booking link" }),
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith("/api/admin/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        partnerCallBookingUrl: "https://calendly.com/ripple/partner",
      }),
    });
    await waitFor(() =>
      expect(onSetSettingsForm).toHaveBeenCalledWith(
        expect.objectContaining({
          partnerCallBookingUrl: "https://calendly.com/ripple/partner",
          // The brand link is untouched by a partner-call save.
          brandCalendlyUrl: "https://calendly.com/brand-demo",
        }),
      ),
    );
  });

  it("clearing it sends null, not an empty string", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    renderTab(baseForm());

    fireEvent.click(screen.getByRole("button", { name: "Edit partner call booking link" }));
    fireEvent.change(screen.getByPlaceholderText("https://calendar.app.google/..."), {
      target: { value: "" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save partner call booking link" }),
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0][1].body).toBe(
      JSON.stringify({ partnerCallBookingUrl: null }),
    );
  });

  it("SHOWS AN ERROR when the save is rejected, instead of pretending it saved", async () => {
    // The sibling brand-billing group swallows failures. That is survivable
    // for a seat price; here a silently-rejected URL would leave the admin
    // believing the forced step is live when it is switched off.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 400 }));
    const { onSetSettingsForm } = renderTab(baseForm());

    fireEvent.click(screen.getByRole("button", { name: "Edit partner call booking link" }));
    fireEvent.change(screen.getByPlaceholderText("https://calendar.app.google/..."), {
      target: { value: "javascript:alert(1)" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Save partner call booking link" }),
    );

    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.getByRole("alert").textContent).toMatch(/http:\/\/ or https:\/\//);
    expect(onSetSettingsForm).not.toHaveBeenCalled();
  });

  it("Cancel discards the edit", () => {
    renderTab(baseForm());
    fireEvent.click(screen.getByRole("button", { name: "Edit partner call booking link" }));
    fireEvent.change(screen.getByPlaceholderText("https://calendar.app.google/..."), {
      target: { value: "https://example.test/discarded" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel partner call booking link edit" }),
    );
    expect(screen.getByText(SEEDED)).toBeInTheDocument();
    expect(screen.queryByText("https://example.test/discarded")).toBeNull();
  });
});

describe("the kill-switch is explained, not just possible", () => {
  it("an unset link says the step is SKIPPED and nobody is blocked", () => {
    // The single most dangerous misreading of this feature is "the field is
    // empty, so creators are stuck". They are not — the step disappears.
    renderTab(baseForm({ partnerCallBookingUrl: null }));
    expect(screen.getByText(/onboarding step is skipped/i)).toBeInTheDocument();
    expect(screen.getByText(/Nobody is blocked/i)).toBeInTheDocument();
  });

  it("the explanation is absent when a link IS set", () => {
    renderTab(baseForm());
    expect(screen.queryByText(/Nobody is blocked/i)).toBeNull();
  });
});

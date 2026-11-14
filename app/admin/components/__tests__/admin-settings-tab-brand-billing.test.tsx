// @vitest-environment jsdom
/**
 * AdminSettingsTab — relocated "Brand billing defaults" settings group.
 *
 * The retired Brand Billing tab's two LIVE global settings (per-seat price,
 * Calendly URL) moved here. This pins:
 *   - both editors render inside the Settings tab (not a separate page)
 *   - each PATCHes /api/admin/settings with ONLY its own field — the exact
 *     payload shape the retired tab used — not the batched settingsForm
 *   - client-side validation on the seat price (NaN / negative rejected,
 *     matching the retired tab byte-for-byte) before any fetch fires
 *   - clearing the Calendly URL sends `null`, not an empty string
 */
import { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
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

/**
 * The Discord platform trending-feed card fetches its OWN config on mount.
 *
 * It used to take a `lazy` prop purely so it would not, which degraded the
 * product to suit this shared `fetch` mock: the owner opened Settings, saw only
 * the kill switch, and had to find a "Load settings" button to pick a channel.
 * The prop is gone; the card loads like every other setting.
 *
 * Stubbing the unrelated child here is the PRECISE fix, not a loosened
 * assertion: every `fetch` expectation in this suite is about the BRAND BILLING
 * group's own requests, and a sibling card's request is noise to them. The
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
    brandCalendlyUrl: "https://calendly.com/old-link",
    // Sibling of brandCalendlyUrl, seeded not null: the creator PARTNER CALL
    // booking link (owner 2026-08-08). Different meeting, different audience.
    partnerCallBookingUrl: "https://calendly.com/swello-ai/onboarding",
    ...overrides,
  };
}

function renderTab(form: SiteSettingsData, onSetSettingsForm = vi.fn()) {
  const result = render(
    <AdminSettingsTab
      settingsForm={form}
      saving={false}
      saveSuccess={false}
      onSetSettingsForm={onSetSettingsForm}
      onSaveSettings={() => {}}
    />,
  );
  return { onSetSettingsForm, rerender: result.rerender };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("AdminSettingsTab — Brand billing defaults group", () => {
  it("labels the site save scope and ignores independently saved billing fields in dirty status", () => {
    const form = baseForm();
    const { rerender } = renderTab(form);
    expect(screen.getByRole("button", { name: "Save site settings" })).toBeInTheDocument();
    expect(screen.getByText(/Save each field here; Save site settings does not save these fields/)).toBeInTheDocument();
    rerender(<AdminSettingsTab settingsForm={{ ...form, brandSeatPriceUsd: 59 }} savedSettings={form} saving={false} saveSuccess={false} onSetSettingsForm={() => {}} onSaveSettings={() => {}} />);
    expect(screen.queryByText("Unsaved site settings")).not.toBeInTheDocument();
    rerender(<AdminSettingsTab settingsForm={{ ...form, maxFreeRefreshes: 8 }} savedSettings={form} saving={false} saveSuccess={false} onSetSettingsForm={() => {}} onSaveSettings={() => {}} />);
    expect(screen.getByText("Unsaved site settings")).toBeInTheDocument();
  });
  it("shows later site edits as unsaved while the last save success is still visible", () => {
    const form = baseForm();
    const onSaveSettings = vi.fn();
    const props = { saving: false, onSetSettingsForm: () => {}, onSaveSettings, savedSettings: form };
    const { rerender } = render(<AdminSettingsTab {...props} settingsForm={form} saveSuccess={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Save site settings" }));
    expect(onSaveSettings).toHaveBeenCalledTimes(1);
    rerender(<AdminSettingsTab {...props} settingsForm={form} saveSuccess />);
    expect(screen.getByText("Site settings saved")).toBeInTheDocument();
    rerender(<AdminSettingsTab {...props} settingsForm={{ ...form, maxFreeRefreshes: 9 }} saveSuccess />);
    expect(screen.getByText("Unsaved site settings")).toBeInTheDocument();
    expect(screen.queryByText("Site settings saved")).not.toBeInTheDocument();
  });
  it("a successful save reads as saved even though the server rewrote updatedAt and canonicalised a value", () => {
    // Production 2026-11-14: the owner saved "AI connector" and the row was
    // written, but the tab kept saying "Unsaved site settings": the old dirty
    // check compared against the snapshot taken at click time, and the PATCH
    // response always carries a new updatedAt.
    const before = { ...baseForm(), updatedAt: "2026-11-14T09:00:00.000Z" } as SiteSettingsData;
    const after = { ...before, updatedAt: "2026-11-14T09:50:20.612Z", opsAlertEmails: "a@x.com, b@y.com" } as SiteSettingsData;
    const props = { saving: false, onSetSettingsForm: () => {}, onSaveSettings: () => {} };
    const { rerender } = render(<AdminSettingsTab {...props} settingsForm={{ ...before, opsAlertEmails: "A@x.com,b@y.com" }} savedSettings={before} saveSuccess={false} />);
    expect(screen.getByText("Unsaved site settings")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save site settings" }));
    rerender(<AdminSettingsTab {...props} settingsForm={after} savedSettings={{ ...after, droppedKeys: [] } as SiteSettingsData} saveSuccess />);
    expect(screen.getByText("Site settings saved")).toBeInTheDocument();
    expect(screen.queryByText("Unsaved site settings")).not.toBeInTheDocument();
  });
  it("renders the relocated group with current seat price + Calendly URL", () => {
    renderTab(baseForm());
    expect(screen.getByText("Brand billing defaults")).toBeInTheDocument();
    expect(screen.getByText("$49.00")).toBeInTheDocument();
    expect(screen.getByText("https://calendly.com/old-link")).toBeInTheDocument();
  });

  it("shows 'Not set' when Calendly URL is null", () => {
    renderTab(baseForm({ brandCalendlyUrl: null }));
    expect(screen.getByText("Not set")).toBeInTheDocument();
  });

  // ── Seat price: happy path ──────────────────────────────────────────────

  it("saves a valid seat price via PATCH {brandSeatPriceUsd} only, updates parent form", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);

    const form = baseForm();
    const { onSetSettingsForm, rerender } = renderTab(form);

    fireEvent.click(screen.getByRole("button", { name: "Edit seat price" }));
    fireEvent.change(screen.getByDisplayValue("49"), {
      target: { value: "75.50" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save seat price" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/settings",
      expect.objectContaining({
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandSeatPriceUsd: 75.5 }),
      }),
    );
    const updatedForm = { ...form, brandSeatPriceUsd: 75.5 };
    await waitFor(() =>
      expect(onSetSettingsForm).toHaveBeenCalledWith(updatedForm),
    );
    // Edit mode closed — the price editor reverted to display mode.
    expect(
      screen.queryByRole("button", { name: "Save seat price" }),
    ).not.toBeInTheDocument();

    // Simulate the parent (page.tsx) applying onSetSettingsForm's result —
    // the display now reflects the saved value.
    rerender(
      <AdminSettingsTab
        settingsForm={updatedForm}
        saving={false}
        saveSuccess={false}
        onSetSettingsForm={onSetSettingsForm}
        onSaveSettings={() => {}}
      />,
    );
    expect(screen.getByText("$75.50")).toBeInTheDocument();
  });

  it("accepts a boundary value of 0 for seat price", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    renderTab(baseForm());

    fireEvent.click(screen.getByRole("button", { name: "Edit seat price" }));
    fireEvent.change(screen.getByDisplayValue("49"), {
      target: { value: "0" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save seat price" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/settings",
      expect.objectContaining({
        body: JSON.stringify({ brandSeatPriceUsd: 0 }),
      }),
    );
  });

  // ── Seat price: negative / adversarial ──────────────────────────────────

  it("rejects an empty/cleared seat price (parseFloat NaN) client-side — no fetch, stays in edit mode", async () => {
    // `<input type="number">` sanitizes non-numeric text to "" at the DOM
    // level (both jsdom and real browsers) — the realistic way a user drives
    // this field to a NaN is clearing it, not typing letters into it.
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderTab(baseForm());

    fireEvent.click(screen.getByRole("button", { name: "Edit seat price" }));
    // Grab the specific price input by its known displayed value BEFORE
    // clearing it — the page has several other `type="number"` inputs
    // (Dashboard refreshes, View tracking, …), so `spinbutton` role alone
    // is ambiguous.
    const priceInput = screen.getByDisplayValue("49");
    fireEvent.change(priceInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save seat price" }));

    expect(fetchMock).not.toHaveBeenCalled();
    // Still in edit mode: the Save button (only rendered while editing) is
    // still on screen, and the input is still empty (no premature commit).
    expect(screen.getByRole("button", { name: "Save seat price" })).toBeInTheDocument();
    expect(priceInput).toHaveValue(null);
  });

  it("rejects a negative seat price client-side — no fetch, stays in edit mode", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderTab(baseForm());

    fireEvent.click(screen.getByRole("button", { name: "Edit seat price" }));
    fireEvent.change(screen.getByDisplayValue("49"), {
      target: { value: "-10" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save seat price" }));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("-10")).toBeInTheDocument();
  });

  it("does not update parent form when the PATCH response is not ok", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: false, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    const { onSetSettingsForm } = renderTab(baseForm());

    fireEvent.click(screen.getByRole("button", { name: "Edit seat price" }));
    fireEvent.change(screen.getByDisplayValue("49"), {
      target: { value: "60" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save seat price" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(onSetSettingsForm).not.toHaveBeenCalled();
    // Still shows the OLD price — no optimistic update on failure, and still
    // in edit mode (no premature exit on a rejected save).
    expect(screen.getByDisplayValue("60")).toBeInTheDocument();
  });

  it("Cancel discards the seat-price edit without saving", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderTab(baseForm());

    fireEvent.click(screen.getByRole("button", { name: "Edit seat price" }));
    fireEvent.change(screen.getByDisplayValue("49"), {
      target: { value: "999" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel seat price edit" }),
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText("$49.00")).toBeInTheDocument();
  });

  // ── Calendly URL ─────────────────────────────────────────────────────────

  it("saves a new Calendly URL via PATCH {brandCalendlyUrl} only", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    const form = baseForm();
    const { onSetSettingsForm } = renderTab(form);

    fireEvent.click(screen.getByRole("button", { name: "Edit Calendly URL" }));
    const urlInput = screen.getByPlaceholderText("https://calendly.com/...");
    fireEvent.change(urlInput, {
      target: { value: "https://calendly.com/new-link" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Calendly URL" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/settings",
      expect.objectContaining({
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandCalendlyUrl: "https://calendly.com/new-link" }),
      }),
    );
    await waitFor(() =>
      expect(onSetSettingsForm).toHaveBeenCalledWith({
        ...form,
        brandCalendlyUrl: "https://calendly.com/new-link",
      }),
    );
  });

  it("clears the Calendly URL to null (not empty string) when saved blank", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    const form = baseForm();
    const { onSetSettingsForm } = renderTab(form);

    fireEvent.click(screen.getByRole("button", { name: "Edit Calendly URL" }));
    const urlInput = screen.getByPlaceholderText("https://calendly.com/...");
    fireEvent.change(urlInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Calendly URL" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/settings",
      expect.objectContaining({
        body: JSON.stringify({ brandCalendlyUrl: null }),
      }),
    );
    await waitFor(() =>
      expect(onSetSettingsForm).toHaveBeenCalledWith({
        ...form,
        brandCalendlyUrl: null,
      }),
    );
  });

  it("Cancel discards the Calendly URL edit without saving", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderTab(baseForm());

    fireEvent.click(screen.getByRole("button", { name: "Edit Calendly URL" }));
    fireEvent.change(screen.getByPlaceholderText("https://calendly.com/..."), {
      target: { value: "https://calendly.com/discarded" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel Calendly URL edit" }),
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText("https://calendly.com/old-link")).toBeInTheDocument();
  });

  it("a network error during save keeps edit mode open (no crash, no parent update)", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("network down"));
    vi.stubGlobal("fetch", fetchMock);
    const { onSetSettingsForm } = renderTab(baseForm());

    fireEvent.click(screen.getByRole("button", { name: "Edit seat price" }));
    fireEvent.change(screen.getByDisplayValue("49"), {
      target: { value: "60" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save seat price" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(onSetSettingsForm).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("60")).toBeInTheDocument();
  });
});

// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SiteSettingsData } from "../components/AdminUI";

vi.mock("next-auth/react", () => ({ useSession: () => ({ status: "authenticated", data: { user: { id: "demo-admin", adminRole: "ADMIN" } } }) }));
vi.mock("@/lib/hooks/useAdminTab", () => ({ useAdminTab: () => ["settings", vi.fn()] }));
vi.mock("framer-motion", () => ({ AnimatePresence: ({ children }: { children: ReactNode }) => children }));
vi.mock("../components/AdminNav", () => ({ AdminNav: () => null }));
vi.mock("../components/AdminSettingsTab", () => ({ default: ({ settingsForm, savedSettings, onSetSettingsForm, onSaveSettings }: { settingsForm: SiteSettingsData | null; savedSettings?: SiteSettingsData | null; onSetSettingsForm: (form: SiteSettingsData) => void; onSaveSettings: () => void }) => settingsForm ? <>
  <button onClick={onSaveSettings}>Save site settings</button>
  <span data-testid="form-updated">{String((settingsForm as { updatedAt?: string }).updatedAt)}</span>
  <span data-testid="saved-updated">{String((savedSettings as { updatedAt?: string } | null | undefined)?.updatedAt)}</span>
  <span data-testid="saved-mode">{String((savedSettings as { mcpConnectorMode?: string } | null | undefined)?.mcpConnectorMode)}</span>
  <button onClick={() => onSetSettingsForm({ ...settingsForm, brandSeatPriceUsd: 59, maxFreeRefreshes: 8 })}>Edit while saving</button>
  <span data-testid="site-value">{settingsForm.maxFreeRefreshes}</span>
  <span data-testid="billing-value">{settingsForm.brandSeatPriceUsd}</span>
</> : null }));
vi.mock("../components/AdminPayoutTreasuryCard", () => ({ default: () => null }));

import AdminPage from "../page";

describe("admin site settings save ownership", () => {
  it("omits fields saved in their own cards from the page-wide PATCH", async () => {
    const form = {
      maxFreeRefreshes: 4,
      brandSeatPriceUsd: 49,
      brandCalendlyUrl: "https://example.invalid/brand",
      partnerCallBookingUrl: "https://example.invalid/creator",
    };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => ({
      ok: true,
      json: async () => init?.method === "PATCH" ? form : url === "/api/admin/settings" ? form : {},
    }));
    vi.stubGlobal("fetch", fetchMock);
    render(createElement(AdminPage));
    fireEvent.click(await screen.findByRole("button", { name: "Save site settings" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => url === "/api/admin/settings" && init?.method === "PATCH")).toBe(true));
    const request = fetchMock.mock.calls.find(([url, init]) => url === "/api/admin/settings" && init?.method === "PATCH");
    const body = JSON.parse(String(request?.[1]?.body));
    expect(body).toEqual({ maxFreeRefreshes: 4 });
  });
  it("never sends the creator roadmap blob, so the server's baseline guard cannot 400 the whole save", async () => {
    // Production 2026-09-28: every "Save settings" 400'd. The GET returns the
    // whole row, roadmap included; the page PATCHed it back without the
    // baseline the route demands, and the route refused the ENTIRE body, so
    // flipping "Allow Discord trending drops" never reached the database.
    const form = { maxFreeRefreshes: 4, trendingDropsEnabled: true, creatorRoadmapOverrides: { steps: {} }, brandSeatPriceUsd: 49, brandCalendlyUrl: null, partnerCallBookingUrl: null };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => ({
      ok: true,
      json: async () => init?.method === "PATCH" ? form : url === "/api/admin/settings" ? form : {},
    }));
    vi.stubGlobal("fetch", fetchMock);
    render(createElement(AdminPage));
    fireEvent.click(await screen.findByRole("button", { name: "Save site settings" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => url === "/api/admin/settings" && init?.method === "PATCH")).toBe(true));
    const request = fetchMock.mock.calls.find(([url, init]) => url === "/api/admin/settings" && init?.method === "PATCH");
    const body = JSON.parse(String(request?.[1]?.body));
    expect(body).toEqual({ maxFreeRefreshes: 4, trendingDropsEnabled: true });
  });
  it("sends both monthly edit limits: a number, null (Unlimited) and 0", async () => {
    const run = async (limits: { proMonthlyEditLimit: number | null; maxMonthlyEditLimit: number | null }) => {
      const form = { maxFreeRefreshes: 4, ...limits, brandSeatPriceUsd: 49, brandCalendlyUrl: null, partnerCallBookingUrl: null };
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => ({
        ok: true,
        json: async () => init?.method === "PATCH" ? form : url === "/api/admin/settings" ? form : {},
      }));
      vi.stubGlobal("fetch", fetchMock);
      const view = render(createElement(AdminPage));
      fireEvent.click(await screen.findByRole("button", { name: "Save site settings" }));
      await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => url === "/api/admin/settings" && init?.method === "PATCH")).toBe(true));
      const request = fetchMock.mock.calls.find(([url, init]) => url === "/api/admin/settings" && init?.method === "PATCH");
      view.unmount();
      return JSON.parse(String(request?.[1]?.body));
    };
    expect(await run({ proMonthlyEditLimit: 7, maxMonthlyEditLimit: 11 })).toEqual({ maxFreeRefreshes: 4, proMonthlyEditLimit: 7, maxMonthlyEditLimit: 11 });
    expect(await run({ proMonthlyEditLimit: null, maxMonthlyEditLimit: 0 })).toEqual({ maxFreeRefreshes: 4, proMonthlyEditLimit: null, maxMonthlyEditLimit: 0 });
  });
  it("says so out loud when the save is refused, instead of looking saved", async () => {
    const form = { maxFreeRefreshes: 4, brandSeatPriceUsd: 49, brandCalendlyUrl: null, partnerCallBookingUrl: null };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => init?.method === "PATCH"
      ? { ok: false, status: 400, json: async () => ({ error: { maxFreeRefreshes: ["Number must be less than or equal to 100"] } }) }
      : { ok: true, json: async () => url === "/api/admin/settings" ? form : {} });
    vi.stubGlobal("fetch", fetchMock);
    render(createElement(AdminPage));
    fireEvent.click(await screen.findByRole("button", { name: "Save site settings" }));
    const alert = await screen.findByTestId("admin-settings-save-error");
    expect(alert).toHaveTextContent("Settings were not saved");
    expect(alert).toHaveTextContent("maxFreeRefreshes");
  });
  it("keeps newer site edits and independently saved values when a site PATCH resolves", async () => {
    const form = { maxFreeRefreshes: 4, brandSeatPriceUsd: 49, brandCalendlyUrl: null, partnerCallBookingUrl: null };
    let finishPatch!: (value: { ok: boolean; json: () => Promise<typeof form> }) => void;
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/admin/settings" && init?.method === "PATCH") {
        return new Promise((resolve) => { finishPatch = resolve; });
      }
      return Promise.resolve({ ok: true, json: async () => url === "/api/admin/settings" ? form : {} });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(createElement(AdminPage));
    fireEvent.click(await screen.findByRole("button", { name: "Save site settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit while saving" }));
    finishPatch({ ok: true, json: async () => ({ ...form, maxFreeRefreshes: 4, brandSeatPriceUsd: 49 }) });
    await waitFor(() => expect(screen.getByTestId("site-value")).toHaveTextContent("8"));
    expect(screen.getByTestId("billing-value")).toHaveTextContent("59");
  });
  it("hands the tab the server's saved row, so a save the server stamps with a new updatedAt reads as saved", async () => {
    // Production 2026-11-14: "Save site settings" wrote mcpConnectorMode, but
    // the tab still said "Unsaved site settings". The tab now compares the form
    // with what the server last returned; both must carry the PATCH's updatedAt.
    const loaded = { maxFreeRefreshes: 4, mcpConnectorMode: "OFF", updatedAt: "2026-11-14T09:00:00.000Z", brandSeatPriceUsd: 49, brandCalendlyUrl: null, partnerCallBookingUrl: null };
    const saved = { ...loaded, mcpConnectorMode: "ALL", updatedAt: "2026-11-14T09:50:20.612Z", droppedKeys: [] };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => ({
      ok: true,
      json: async () => init?.method === "PATCH" ? saved : url === "/api/admin/settings" ? loaded : {},
    }));
    vi.stubGlobal("fetch", fetchMock);
    render(createElement(AdminPage));
    expect(await screen.findByTestId("saved-updated")).toHaveTextContent("2026-11-14T09:00:00.000Z");
    fireEvent.click(screen.getByRole("button", { name: "Save site settings" }));
    await waitFor(() => expect(screen.getByTestId("saved-updated")).toHaveTextContent("2026-11-14T09:50:20.612Z"));
    expect(screen.getByTestId("form-updated")).toHaveTextContent("2026-11-14T09:50:20.612Z");
    expect(screen.getByTestId("saved-mode")).toHaveTextContent("ALL");
  });
});

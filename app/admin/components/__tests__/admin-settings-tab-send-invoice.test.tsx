// @vitest-environment jsdom
/**
 * AdminSettingsTab — restored "Send Stripe invoice" action.
 *
 * PR #847 deleted AdminBrandBillingTab, which held the ONLY UI caller of the
 * still-live POST /api/admin/brand-billing/invoice. This suite pins the
 * restored trigger, now living in the Settings tab's Brand-billing card:
 *   - the brand list loads lazily from GET /api/admin/brand-billing (the same
 *     endpoint the Invoices tab uses) only after the selector is opened, so
 *     the Settings tab adds NO fetch on initial render
 *   - Send POSTs the EXACT legacy payload `{ brandId }` to
 *     /api/admin/brand-billing/invoice for the selected brand
 *   - success and error responses render their respective feedback banners
 *   - NO POST fires unless the admin explicitly confirms
 *   - a $0 computed amount is blocked client-side before any POST
 */
import { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { SiteSettingsData } from "@/app/admin/components/AdminUI";
import { closeOptions } from "@/__tests__/helpers/select-field";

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
 * assertion. This suite's headline test is "does NOT fetch BRANDS on initial
 * render" — a claim about `/api/admin/brand-billing`, which is still asserted
 * exactly as written; a sibling card's request to a different endpoint was
 * never what it meant. The tab's real mount-time network footprint is not
 * dropped — it is pinned explicitly, and more strictly than before, by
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

interface BrandRow {
  id: string;
  email: string;
  brandName: string | null;
  stripeCustomerId: string | null;
  seatCount: number;
  createdAt: string;
}

const ACME: BrandRow = {
  id: "brand_acme",
  email: "billing@acme.test",
  brandName: "Acme Co",
  stripeCustomerId: "cus_acme",
  seatCount: 3,
  createdAt: "2026-01-01T00:00:00.000Z",
};

/**
 * URL-routed fetch stub. GET /api/admin/brand-billing returns the given brand
 * rows; POST /api/admin/brand-billing/invoice returns `invoiceResponse`.
 */
function stubFetch(opts: {
  brands?: BrandRow[];
  invoiceResponse?: { ok: boolean; body: Record<string, unknown> };
}) {
  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/admin/brand-billing" && (!init || init.method !== "POST")) {
      return {
        ok: true,
        json: async () => ({
          brands: opts.brands ?? [],
          brandSeatPriceUsd: 49,
          brandCalendlyUrl: null,
        }),
      } as Response;
    }
    if (url === "/api/admin/brand-billing/invoice" && init?.method === "POST") {
      const r = opts.invoiceResponse ?? {
        ok: true,
        body: { invoiceId: "in_1", amountCents: 14700, seatCount: 3 },
      };
      return { ok: r.ok, json: async () => r.body } as Response;
    }
    throw new Error(`unexpected fetch: ${init?.method ?? "GET"} ${url}`);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

function renderTab(form: SiteSettingsData = baseForm()) {
  render(
    <AdminSettingsTab
      settingsForm={form}
      saving={false}
      saveSuccess={false}
      onSetSettingsForm={vi.fn()}
      onSaveSettings={() => {}}
    />,
  );
}

/**
 * Owner 2026-10-29: the brand picker is the app's SelectField (Radix), so the
 * lazy load fires when the menu OPENS (it was the native select's focus).
 * Open, wait for the GET, then click the brand's option.
 */
async function openSelectorAndPick(mock: ReturnType<typeof stubFetch>, name: RegExp) {
  const select = screen.getByLabelText("Brand to invoice");
  fireEvent.click(select);
  await waitFor(() =>
    expect(mock).toHaveBeenCalledWith("/api/admin/brand-billing"),
  );
  // Option is present once brands resolve.
  fireEvent.click(await screen.findByRole("option", { name }));
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminSettingsTab — Send Stripe invoice", () => {
  it("renders the send-invoice control and does NOT fetch brands on initial render", () => {
    const mock = stubFetch({ brands: [ACME] });
    renderTab();

    expect(screen.getByText("Send Stripe invoice")).toBeInTheDocument();
    // Lazy load: nothing fetched until the selector is opened.
    expect(mock).not.toHaveBeenCalled();
    // Send disabled until a brand is chosen.
    expect(screen.getByRole("button", { name: /Send invoice/ })).toBeDisabled();
  });

  it("POSTs the exact legacy {brandId} payload for the selected brand and renders success feedback", async () => {
    const mock = stubFetch({
      brands: [ACME],
      invoiceResponse: {
        ok: true,
        body: { invoiceId: "in_1", amountCents: 14700, seatCount: 3 },
      },
    });
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderTab();

    await openSelectorAndPick(mock, /Acme Co/);
    fireEvent.click(screen.getByRole("button", { name: /Send invoice/ }));

    await waitFor(() =>
      expect(mock).toHaveBeenCalledWith(
        "/api/admin/brand-billing/invoice",
        expect.objectContaining({
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ brandId: "brand_acme" }),
        }),
      ),
    );
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    // Success banner shows the amount returned by the endpoint ($147.00).
    expect(
      await screen.findByText("Invoice sent to Acme Co: $147.00"),
    ).toBeInTheDocument();
  });

  it("renders an error banner when the invoice endpoint responds not-ok", async () => {
    const mock = stubFetch({
      brands: [ACME],
      invoiceResponse: {
        ok: false,
        body: { error: "Stripe customer not found" },
      },
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderTab();

    await openSelectorAndPick(mock, /Acme Co/);
    fireEvent.click(screen.getByRole("button", { name: /Send invoice/ }));

    expect(
      await screen.findByText("Error: Stripe customer not found"),
    ).toBeInTheDocument();
    // Exactly one POST attempt — the GET plus one invoice POST.
    const postCalls = mock.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === "POST",
    );
    expect(postCalls).toHaveLength(1);
  });

  it("does NOT POST when the admin cancels the confirm dialog", async () => {
    const mock = stubFetch({ brands: [ACME] });
    vi.spyOn(window, "confirm").mockReturnValue(false);
    renderTab();

    await openSelectorAndPick(mock, /Acme Co/);
    fireEvent.click(screen.getByRole("button", { name: /Send invoice/ }));

    // Give any (erroneous) async POST a chance to fire.
    await Promise.resolve();
    const postCalls = mock.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === "POST",
    );
    expect(postCalls).toHaveLength(0);
    expect(
      screen.queryByText(/Invoice sent to/),
    ).not.toBeInTheDocument();
  });

  it("blocks a $0 computed amount client-side (no confirm, no POST)", async () => {
    // seatCount 3 x $0 per seat = $0 → guarded before any network call.
    const mock = stubFetch({ brands: [ACME] });
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderTab(baseForm({ brandSeatPriceUsd: 0 }));

    await openSelectorAndPick(mock, /Acme Co/);
    fireEvent.click(screen.getByRole("button", { name: /Send invoice/ }));

    expect(confirmSpy).not.toHaveBeenCalled();
    const postCalls = mock.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === "POST",
    );
    expect(postCalls).toHaveLength(0);
    expect(
      await screen.findByText(/Cannot send invoice. Amount is \$0/),
    ).toBeInTheDocument();
  });
});

describe("AdminSettingsTab — Send Stripe invoice: GET failure robustness", () => {
  it("shows an error banner when GET /api/admin/brand-billing fails, and Send stays disabled", async () => {
    const mock = vi.fn(async (url: string) => {
      if (url === "/api/admin/brand-billing") {
        return { ok: false, json: async () => ({ error: "boom" }) } as Response;
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", mock);
    renderTab();

    const select = screen.getByLabelText("Brand to invoice");
    fireEvent.click(select);

    await waitFor(() =>
      expect(mock).toHaveBeenCalledWith("/api/admin/brand-billing"),
    );
    expect(
      await screen.findByText(/Failed to load brands/),
    ).toBeInTheDocument();
    // No brands loaded, so nothing selectable — Send stays disabled.
    closeOptions();
    expect(screen.getByRole("button", { name: /Send invoice/ })).toBeDisabled();
  });

  it("re-fetches on the next selector open after a GET failure, and a successful retry clears the error banner and populates options", async () => {
    let getCount = 0;
    const mock = vi.fn(async (url: string) => {
      if (url === "/api/admin/brand-billing") {
        getCount += 1;
        if (getCount === 1) {
          return { ok: false, json: async () => ({ error: "boom" }) } as Response;
        }
        return {
          ok: true,
          json: async () => ({
            brands: [ACME],
            brandSeatPriceUsd: 49,
            brandCalendlyUrl: null,
          }),
        } as Response;
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", mock);
    renderTab();

    const select = screen.getByLabelText("Brand to invoice");

    // First open: GET fails, error banner shows.
    fireEvent.click(select);
    await waitFor(() => expect(mock).toHaveBeenCalledTimes(1));
    await screen.findByText(/Failed to load brands/);

    // Second open (the admin re-opens the selector): must re-fetch, not
    // stay bricked by a stale non-null `brands` value.
    closeOptions();
    fireEvent.click(select);
    await waitFor(() => expect(mock).toHaveBeenCalledTimes(2));

    await screen.findByRole("option", { name: /Acme Co/ });
    expect(
      screen.queryByText(/Failed to load brands/),
    ).not.toBeInTheDocument();
  });
});

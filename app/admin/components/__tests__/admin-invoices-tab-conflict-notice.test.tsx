// @vitest-environment jsdom
/**
 * AdminInvoicesTab — invoice-CAS conflict notice (owner decision: "invoice
 * notice", PR #871 CAS handling).
 *
 * A 409-class conflict from the finalize(issue)/mark-paid CAS (the invoice
 * was voided/changed concurrently) must surface a VISIBLE, persistent notice
 * ("This invoice changed in another session — refresh") with a refresh
 * action that refetches the list — never leave the stale row silently in
 * place. A plain 500 from the same routes must NOT trigger the notice; it
 * keeps the existing generic error banner.
 */
import { createElement, type ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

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
}));

import AdminInvoicesTab from "@/app/admin/components/AdminInvoicesTab";
import type { InvoiceUI } from "@/app/admin/components/invoices/invoice-ui-types";

const NOTICE_TEXT = "This invoice changed in another session — refresh";

function makeInvoice(overrides: Partial<InvoiceUI> = {}): InvoiceUI {
  return {
    id: "inv_1",
    invoiceNumber: "INV-0001",
    brandId: "brand_1",
    status: "DRAFT",
    structure: "FLAT_MONTHLY",
    seats: null,
    perSeat: null,
    flatMonthly: 100,
    currency: "USD",
    invoiceDate: "2026-01-01T00:00:00.000Z",
    dueDate: null,
    terms: "Due on receipt",
    periodLabel: null,
    subtotal: 100,
    tax: 0,
    total: 100,
    paymentMethods: ["ACH"],
    notes: null,
    billToName: "Acme Co",
    billToEmail: "billing@acme.test",
    billToLine: null,
    coverNote: null,
    s3Path: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    issuedAt: null,
    paidAt: null,
    lineItems: [],
    ...overrides,
  };
}

/**
 * URL-routed fetch stub.
 *  - GET  /api/admin/invoices          -> `listInvoices()` (called fresh each time)
 *  - GET  /api/admin/brand-billing     -> empty brands (irrelevant to this suite)
 *  - POST /api/admin/invoices/:id/:action -> `actionResponse` (consumed once, then
 *    falls back to a 200 success so a refetch-triggered re-render never throws)
 */
function stubFetch(opts: {
  listInvoices: () => InvoiceUI[];
  actionResponse?: { status: number; body: Record<string, unknown> };
  // Optional per-GET override, indexed by GET call number (0 = initial mount).
  // Return `{ reject: true }` to simulate a network failure, `{ status }` to
  // simulate a non-2xx response, or `undefined` for the default success.
  onGet?: (callIndex: number) => { reject: true } | { status: number } | undefined;
}) {
  const getCalls: string[] = [];
  const postCalls: string[] = [];
  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/admin/invoices" && (!init || init.method === undefined)) {
      const idx = getCalls.length;
      getCalls.push(url);
      const override = opts.onGet?.(idx);
      if (override) {
        if ("reject" in override) throw new Error("network down");
        return {
          ok: override.status < 300,
          status: override.status,
          json: async () => ({}),
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ invoices: opts.listInvoices() }),
      } as Response;
    }
    if (url === "/api/admin/brand-billing") {
      return { ok: true, status: 200, json: async () => ({ brands: [] }) } as Response;
    }
    if (url.startsWith("/api/admin/invoices/") && init?.method === "POST") {
      postCalls.push(url);
      const r = opts.actionResponse;
      if (r) {
        return { ok: r.status < 300, status: r.status, json: async () => r.body } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ invoice: makeInvoice({ status: "ISSUED" }) }),
      } as Response;
    }
    throw new Error(`unexpected fetch: ${init?.method ?? "GET"} ${url}`);
  });
  vi.stubGlobal("fetch", mock);
  return { mock, getCalls, postCalls };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminInvoicesTab — conflict notice", () => {
  it("(a) a 409 conflict from mark-paid renders the persistent notice, and its Refresh action refetches the list", async () => {
    const issued = makeInvoice({ status: "ISSUED" });
    const { mock, getCalls } = stubFetch({
      listInvoices: () => [issued],
      actionResponse: {
        status: 409,
        body: {
          error:
            "Invoice must be fully issued before it can be marked paid (status changed concurrently)",
        },
      },
    });

    render(<AdminInvoicesTab />);
    await screen.findByTitle("Mark paid");

    expect(screen.queryByText(NOTICE_TEXT)).not.toBeInTheDocument();

    fireEvent.click(screen.getByTitle("Mark paid"));

    // The persistent notice is ADDITIVE — it layers on top of the existing
    // (pre-existing, round-8/9 hardened) specific error banner, it does not
    // replace it.
    await screen.findByText(NOTICE_TEXT);
    expect(
      screen.getByText(
        "Error: Invoice must be fully issued before it can be marked paid (status changed concurrently)",
      ),
    ).toBeInTheDocument();

    const getCallsBeforeRefresh = getCalls.length;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() => expect(getCalls.length).toBe(getCallsBeforeRefresh + 1));
    expect(mock.mock.calls.some(([url]) => url === "/api/admin/invoices")).toBe(true);

    // Verified-successful reload dismisses the notice (existing behavior).
    await waitFor(() =>
      expect(screen.queryByText(NOTICE_TEXT)).not.toBeInTheDocument(),
    );
  });

  it("(a2) when the Refresh refetch REJECTS (network failure), the notice STAYS and a generic error banner surfaces", async () => {
    const issued = makeInvoice({ status: "ISSUED" });
    const { getCalls } = stubFetch({
      listInvoices: () => [issued],
      actionResponse: {
        status: 409,
        body: { error: "status changed concurrently" },
      },
      // Initial mount GET (idx 0) succeeds; the refresh GET (idx >= 1) rejects.
      onGet: (idx) => (idx >= 1 ? { reject: true } : undefined),
    });

    render(<AdminInvoicesTab />);
    await screen.findByTitle("Mark paid");
    fireEvent.click(screen.getByTitle("Mark paid"));
    await screen.findByText(NOTICE_TEXT);

    const before = getCalls.length;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

    // The failed refetch fired but the warning is NOT dismissed over stale rows.
    await waitFor(() => expect(getCalls.length).toBe(before + 1));
    await screen.findByText("Error: Failed to refresh — please try again");
    expect(screen.getByText(NOTICE_TEXT)).toBeInTheDocument();
  });

  it("(a3) when the Refresh refetch returns a non-2xx, the notice STAYS and a generic error banner surfaces", async () => {
    const issued = makeInvoice({ status: "ISSUED" });
    const { getCalls } = stubFetch({
      listInvoices: () => [issued],
      actionResponse: {
        status: 409,
        body: { error: "status changed concurrently" },
      },
      // Initial mount GET (idx 0) succeeds; the refresh GET (idx >= 1) 500s.
      onGet: (idx) => (idx >= 1 ? { status: 500 } : undefined),
    });

    render(<AdminInvoicesTab />);
    await screen.findByTitle("Mark paid");
    fireEvent.click(screen.getByTitle("Mark paid"));
    await screen.findByText(NOTICE_TEXT);

    const before = getCalls.length;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() => expect(getCalls.length).toBe(before + 1));
    await screen.findByText("Error: Failed to refresh — please try again");
    expect(screen.getByText(NOTICE_TEXT)).toBeInTheDocument();
  });

  it("(b) a successful action does NOT render the conflict notice", async () => {
    const draft = makeInvoice({ status: "DRAFT" });
    stubFetch({
      listInvoices: () => [draft],
      actionResponse: {
        status: 200,
        body: { invoice: makeInvoice({ status: "ISSUED" }) },
      },
    });

    render(<AdminInvoicesTab />);
    await screen.findByTitle("Issue");

    fireEvent.click(screen.getByTitle("Issue"));

    await screen.findByText(/Invoice INV-0001 updated/);
    expect(screen.queryByText(NOTICE_TEXT)).not.toBeInTheDocument();
  });

  it("(c) a 500 from mark-paid falls through to the generic error banner, NOT the conflict notice", async () => {
    const issued = makeInvoice({ status: "ISSUED" });
    stubFetch({
      listInvoices: () => [issued],
      actionResponse: {
        status: 500,
        body: { error: "Internal error" },
      },
    });

    render(<AdminInvoicesTab />);
    await screen.findByTitle("Mark paid");

    fireEvent.click(screen.getByTitle("Mark paid"));

    await screen.findByText("Error: Internal error");
    expect(screen.queryByText(NOTICE_TEXT)).not.toBeInTheDocument();
  });

  it("(c2) a 409 from void (not issue/mark-paid) is NOT the conflict class — generic banner instead", async () => {
    const draft = makeInvoice({ status: "DRAFT" });
    // confirm() gate on void — auto-accept.
    vi.spyOn(window, "confirm").mockReturnValue(true);
    stubFetch({
      listInvoices: () => [draft],
      actionResponse: {
        status: 409,
        body: { error: "Invoice cannot be voided (status changed concurrently)" },
      },
    });

    render(<AdminInvoicesTab />);
    await screen.findByTitle("Void");

    fireEvent.click(screen.getByTitle("Void"));

    await screen.findByText(/^Error: Invoice cannot be voided/);
    expect(screen.queryByText(NOTICE_TEXT)).not.toBeInTheDocument();
  });

  it("(d) double-clicking Refresh issues one refetch per click and never duplicates rows", async () => {
    const issued = makeInvoice({ status: "ISSUED" });
    const { getCalls } = stubFetch({
      listInvoices: () => [issued],
      actionResponse: {
        status: 409,
        body: { error: "status changed concurrently" },
      },
    });

    render(<AdminInvoicesTab />);
    await screen.findByTitle("Mark paid");
    fireEvent.click(screen.getByTitle("Mark paid"));
    await screen.findByText(NOTICE_TEXT);

    const before = getCalls.length;
    const refreshBtn = screen.getByRole("button", { name: "Refresh" });
    fireEvent.click(refreshBtn);
    fireEvent.click(refreshBtn);

    await waitFor(() => expect(getCalls.length).toBe(before + 2));

    // Exactly one row rendered — loadInvoices REPLACES state, never appends.
    expect(screen.getAllByText("INV-0001")).toHaveLength(1);
  });
});

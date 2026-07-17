// @vitest-environment jsdom
/**
 * AdminInvoicesTab — issue() action conflict handling (F3, round-8 billing seam).
 *
 * The issue endpoint now returns 409 + the authoritative invoice body on a
 * void-loss (a concurrent void() superseded the in-flight issuance). Because
 * runAction() keys success on `res.ok`, a naive handler would treat that 409 as
 * a GENERIC failure and leave the on-screen row stale (still DRAFT) while the
 * server-authoritative state is VOID. The fix: a 409 CARRYING an invoice body is
 * reconciled into the row + surfaces a conflict toast; a 409 WITHOUT an invoice
 * (the distinct lost-start-CAS race) stays a plain error and does NOT touch the
 * row; and true 2xx responses are unaffected.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// framer-motion's animated wrappers add async layout effects that jsdom can't
// drive; render children directly so the tab's content is synchronously present.
vi.mock("framer-motion", () => ({
  motion: new Proxy(
    {},
    {
      get:
        () =>
        ({ children }: { children?: React.ReactNode }) =>
          <div>{children}</div>,
    },
  ),
}));

// The child table/modal are exercised by their own suites — here we only need a
// seam to fire onIssue(invoice) and to observe the row's current status.
vi.mock("@/app/admin/components/invoices/InvoiceTable", () => ({
  default: ({
    invoices,
    onIssue,
  }: {
    invoices: { id: string; invoiceNumber: string; status: string }[];
    onIssue: (invoice: { id: string }) => void;
  }) => (
    <div>
      {invoices.map((inv) => (
        <div key={inv.id}>
          <span data-testid={`status-${inv.id}`}>{inv.status}</span>
          <button data-testid={`issue-${inv.id}`} onClick={() => onIssue(inv)}>
            issue
          </button>
        </div>
      ))}
    </div>
  ),
}));
vi.mock("@/app/admin/components/invoices/InvoiceFormModal", () => ({
  default: () => null,
}));

import AdminInvoicesTab from "@/app/admin/components/AdminInvoicesTab";

const DRAFT_INVOICE = {
  id: "inv-1",
  invoiceNumber: "RUGC-0001",
  brandId: "brand-1",
  status: "DRAFT",
};

/**
 * Route the two mount GETs (invoices + brands) and the issue POST. `postResponse`
 * lets each test choose the POST outcome (status + body).
 */
function stubFetch(postResponse: { ok: boolean; status: number; body: unknown }) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "POST" && url.includes("/issue")) {
      return {
        ok: postResponse.ok,
        status: postResponse.status,
        json: async () => postResponse.body,
      } as unknown as Response;
    }
    if (url.includes("/api/admin/invoices")) {
      return { ok: true, status: 200, json: async () => ({ invoices: [DRAFT_INVOICE] }) } as unknown as Response;
    }
    // brand-billing
    return { ok: true, status: 200, json: async () => ({ brands: [] }) } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function renderAndAwaitRow() {
  render(<AdminInvoicesTab />);
  // The mount fetch populates the row; wait for it before interacting.
  await screen.findByTestId("status-inv-1");
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminInvoicesTab — issue() void-loss conflict (F3)", () => {
  it("409 + authoritative VOID invoice -> reconciles the row to VOID and shows a conflict toast (NOT a generic failure, and the row is not left stale DRAFT)", async () => {
    stubFetch({
      ok: false,
      status: 409,
      body: { invoice: { ...DRAFT_INVOICE, status: "VOID" } },
    });
    await renderAndAwaitRow();
    expect(screen.getByTestId("status-inv-1")).toHaveTextContent("DRAFT");

    await userEvent.click(screen.getByTestId("issue-inv-1"));

    // The row is reconciled to the server-authoritative VOID — never left stale DRAFT.
    await waitFor(() => expect(screen.getByTestId("status-inv-1")).toHaveTextContent("VOID"));
    // A conflict toast is surfaced, naming the concurrent void — not a generic
    // "Action failed".
    expect(screen.getByText(/was voided by another action/i)).toBeInTheDocument();
    expect(screen.queryByText(/Action failed/i)).not.toBeInTheDocument();
  });

  it("409 WITHOUT an invoice (lost-start-CAS race) -> plain error toast, the row is NOT updated", async () => {
    stubFetch({
      ok: false,
      status: 409,
      body: { error: "Invoice is no longer a draft (issuance in progress or complete)" },
    });
    await renderAndAwaitRow();

    await userEvent.click(screen.getByTestId("issue-inv-1"));

    await waitFor(() =>
      expect(screen.getByText(/no longer a draft/i)).toBeInTheDocument(),
    );
    // No authoritative invoice was returned, so the row stays as-is (DRAFT).
    expect(screen.getByTestId("status-inv-1")).toHaveTextContent("DRAFT");
    expect(screen.queryByText(/was voided by another action/i)).not.toBeInTheDocument();
  });

  it("true 200 success -> row updates to the returned invoice and shows the normal 'updated' toast (res.ok path untouched)", async () => {
    stubFetch({
      ok: true,
      status: 200,
      body: { invoice: { ...DRAFT_INVOICE, status: "ISSUED" } },
    });
    await renderAndAwaitRow();

    await userEvent.click(screen.getByTestId("issue-inv-1"));

    await waitFor(() => expect(screen.getByTestId("status-inv-1")).toHaveTextContent("ISSUED"));
    expect(screen.getByText(/RUGC-0001 updated/i)).toBeInTheDocument();
    // The success path never renders a conflict/error toast.
    expect(screen.queryByText(/Error:/i)).not.toBeInTheDocument();
  });
});

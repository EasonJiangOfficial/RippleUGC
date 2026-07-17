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
    onMarkPaid,
  }: {
    invoices: { id: string; invoiceNumber: string; status: string }[];
    onIssue: (invoice: { id: string }) => void;
    onMarkPaid: (invoice: { id: string }) => void;
  }) => (
    <div>
      {invoices.map((inv) => (
        <div key={inv.id}>
          <span data-testid={`status-${inv.id}`}>{inv.status}</span>
          <button data-testid={`issue-${inv.id}`} onClick={() => onIssue(inv)}>
            issue
          </button>
          {/* mark-paid has no confirm() guard (unlike void), so it's the clean seam
              for exercising the client's "wrong action" 409-with-row rejection. */}
          <button data-testid={`markpaid-${inv.id}`} onClick={() => onMarkPaid(inv)}>
            mark-paid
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
    // Match ANY lifecycle action POST (issue / mark-paid / void) so a test can drive
    // the "wrong action" path — a non-issue action receiving a 409-with-row body must
    // still be rejected by the client.
    if (method === "POST" && /\/(issue|mark-paid|void)$/.test(url)) {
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

/**
 * Round-9 hardening (item 2): the client MUST NOT trust a 409 `data.invoice`
 * wholesale. It reconciles ONLY when the failed action is `issue`, the returned
 * invoice's id matches THIS row, and its status is VOID. Every malformed,
 * mismatched, non-VOID, or wrong-action 409 body falls through to the plain
 * error toast and NEVER replaces the row. Item 3: a pre-check VOID 409 is the
 * same wire shape as the finalize-path VOID 409, so it reconciles the same way.
 */
describe("AdminInvoicesTab — round-9 hardened 409 validation (item 2 negatives)", () => {
  it("MISMATCHED id: 409 + VOID invoice whose id is NOT this row -> row NOT replaced (never key on a foreign id), plain error, row stays DRAFT", async () => {
    stubFetch({
      ok: false,
      status: 409,
      body: { invoice: { ...DRAFT_INVOICE, id: "inv-OTHER", status: "VOID" } },
    });
    await renderAndAwaitRow();

    await userEvent.click(screen.getByTestId("issue-inv-1"));

    await waitFor(() => expect(screen.getByText(/Error:/i)).toBeInTheDocument());
    // The foreign-id body never replaced our row: inv-1 is still present + DRAFT, and
    // no phantom inv-OTHER row was injected.
    expect(screen.getByTestId("status-inv-1")).toHaveTextContent("DRAFT");
    expect(screen.queryByTestId("status-inv-OTHER")).not.toBeInTheDocument();
    expect(screen.queryByText(/was voided by another action/i)).not.toBeInTheDocument();
  });

  it("NON-VOID status: 409 + invoice matching this row but status ISSUED -> row NOT replaced, plain error (only VOID reconciles)", async () => {
    stubFetch({
      ok: false,
      status: 409,
      body: { invoice: { ...DRAFT_INVOICE, status: "ISSUED" } },
    });
    await renderAndAwaitRow();

    await userEvent.click(screen.getByTestId("issue-inv-1"));

    await waitFor(() => expect(screen.getByText(/Error:/i)).toBeInTheDocument());
    expect(screen.getByTestId("status-inv-1")).toHaveTextContent("DRAFT");
    expect(screen.queryByText(/was voided by another action/i)).not.toBeInTheDocument();
  });

  it("MALFORMED body: 409 with { invoice: null } -> row NOT replaced, plain error toast", async () => {
    stubFetch({ ok: false, status: 409, body: { invoice: null } });
    await renderAndAwaitRow();

    await userEvent.click(screen.getByTestId("issue-inv-1"));

    await waitFor(() => expect(screen.getByText(/Error:/i)).toBeInTheDocument());
    expect(screen.getByTestId("status-inv-1")).toHaveTextContent("DRAFT");
    expect(screen.queryByText(/was voided by another action/i)).not.toBeInTheDocument();
  });

  it("WRONG action: a NON-issue action (mark-paid) that receives a 409 + VOID row -> NOT reconciled (only issue reconciles), plain error, row stays DRAFT", async () => {
    // No route actually returns a 409-with-row for mark-paid, but the client must be
    // defensive: a 409-with-VOID-row arriving on any action OTHER than issue is not
    // trusted to replace the row.
    stubFetch({
      ok: false,
      status: 409,
      body: { invoice: { ...DRAFT_INVOICE, status: "VOID" } },
    });
    await renderAndAwaitRow();

    await userEvent.click(screen.getByTestId("markpaid-inv-1"));

    await waitFor(() => expect(screen.getByText(/Error:/i)).toBeInTheDocument());
    expect(screen.getByTestId("status-inv-1")).toHaveTextContent("DRAFT");
    expect(screen.queryByText(/was voided by another action/i)).not.toBeInTheDocument();
  });

  it("item 3: a PRE-CHECK VOID 409 (same wire shape as the finalize-path VOID) on the issue action -> row flips to VOID through the same validated path", async () => {
    // The issue route's assertIssuable pre-check now returns 409 + the authoritative
    // VOID row when the invoice was concurrently voided. From the client it is
    // indistinguishable from the finalize-path VOID 409, and reconciles identically.
    stubFetch({
      ok: false,
      status: 409,
      body: { invoice: { ...DRAFT_INVOICE, status: "VOID" } },
    });
    await renderAndAwaitRow();
    expect(screen.getByTestId("status-inv-1")).toHaveTextContent("DRAFT");

    await userEvent.click(screen.getByTestId("issue-inv-1"));

    await waitFor(() => expect(screen.getByTestId("status-inv-1")).toHaveTextContent("VOID"));
    expect(screen.getByText(/was voided by another action/i)).toBeInTheDocument();
  });
});

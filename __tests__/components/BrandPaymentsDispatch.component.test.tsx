// @vitest-environment jsdom
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import Page from "@/app/brand/payments/page";
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));
vi.mock("@/components/brand/PaymentsCreatorRoster", () => ({ PaymentsCreatorRoster: () => null }));
vi.mock("@/components/brand/BrandFundingSection", () => ({ BrandFundingSection: () => null }));
vi.mock("@/components/brand/CloseCycleConfirmModal", () => ({ CloseCycleConfirmModal: (p: any) => p.isOpen ? <button onClick={p.onConfirm}>Confirm test close</button> : null }));
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        function Motion({ children, ...props }: Record<string, unknown>) {
          const {
            initial: _i,
            animate: _a,
            exit: _e,
            transition: _t,
            whileHover: _wh,
            whileTap: _wt,
            layout: _l,
            ...rest
          } = props as Record<string, unknown>;
          return React.createElement(tag, rest, children as never);
        },
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy(
      {},
      { get: (_target, key: string) => passthrough(String(key)) },
    ),
  };
});


const cycle = { id: "cycle-1", campaignId: "campaign-1", campaign: { name: "Demo", color: "var(--color-primary)" }, frequency: "MONTHLY", periodStart: "2026-08-01T00:00:00Z", periodEnd: "2026-09-01T00:00:00Z", status: "CLOSED", payoutRoute: "WISE_BATCH", totalAmount: 100, totalOwed: 100, closedAt: "2026-09-01T00:00:00Z", entries: [], latestViewSnapshot: null, dispatchPending: true, canRetryWiseBatch: true };
let rows: any[];
let retryResponse: Response;
let calls: ReturnType<typeof vi.fn>;
const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response;
beforeEach(() => {
 rows = [{ ...cycle }]; retryResponse = json({ ok: true, jobId: "retry-1", payCycleId: cycle.id });
 calls = vi.fn(async (url: string) => {
  if (url.endsWith("/retry-wise-batch")) return retryResponse;
  if (url.endsWith("/close")) return json({ closed: true, dispatchPending: true });
  if (url === "/api/brand/pay-cycles") return json(rows);
  if (url.includes("funding-preview")) return json({ route: "LEGACY_MANUAL" });
  if (url === "/api/brand/payments") return json({ payments: [], summary: {} });
  if (url === "/api/brand/campaigns") return json([]);
  return json({});
 }); vi.stubGlobal("fetch", calls);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
it("shows saved pending dispatch after reload and queues an eligible retry without claiming payment", async () => {
 render(<Page />);
 await screen.findByText(/Payout dispatch pending/);
 fireEvent.click(screen.getByRole("button", { name: "Retry Wise payouts" }));
 await screen.findByText(/Wise retry queued/);
 expect(calls.mock.calls.filter(([u]) => u.endsWith("/retry-wise-batch"))).toHaveLength(1);
 expect(screen.queryByRole("button", { name: /Close.*Cycle/i })).not.toBeInTheDocument();
});
it("keeps a committed pending close closed even when refresh returns the old OPEN row", async () => {
 rows = [{ ...cycle, status: "OPEN", dispatchPending: false, canRetryWiseBatch: false }];
 render(<Page />);
 fireEvent.click(await screen.findByText(/Aug 1/));
 fireEvent.click(await screen.findByRole("button", { name: /Close.*Cycle/i }));
 fireEvent.click(await screen.findByRole("button", { name: "Confirm test close" }));
 await waitFor(() => expect(toast.info).toHaveBeenCalledWith("Pay cycle closed. Payout dispatch is pending; automatic recovery will retry."));
 await screen.findByText(/Payout dispatch pending/);
 expect(screen.queryByRole("button", { name: /Close.*Cycle/i })).not.toBeInTheDocument();
});
it("does not offer retry without server eligibility", async () => {
 rows = [{ ...cycle, canRetryWiseBatch: false }]; render(<Page />);
 await screen.findByText(/Payout dispatch pending/);
 expect(screen.queryByRole("button", { name: "Retry Wise payouts" })).not.toBeInTheDocument();
});
it("shows retry refusal without losing pending state or claiming success", async () => {
 retryResponse = json({ error: "Only owners can retry a Wise payout" }, 403); render(<Page />);
 fireEvent.click(await screen.findByRole("button", { name: "Retry Wise payouts" }));
 await screen.findByText("Only owners can retry a Wise payout");
 expect(screen.getByText(/Payout dispatch pending/)).toBeInTheDocument();
 expect(screen.queryByText(/Wise retry queued/)).not.toBeInTheDocument();
});
it("requires a fresh status read after an unknown retry response", async () => {
 retryResponse = json({}); render(<Page />);
 fireEvent.click(await screen.findByRole("button", { name: "Retry Wise payouts" }));
 await screen.findByText("Wise retry status unknown");
 expect(screen.queryByRole("button", { name: "Retry Wise payouts" })).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole("button", { name: "Refresh payout status" }));
 await screen.findByRole("button", { name: "Retry Wise payouts" });
 expect(calls.mock.calls.filter(([u]) => u.endsWith("/retry-wise-batch"))).toHaveLength(1);
});
it("hides the queue acknowledgement after an authoritative refresh has no remaining work", async () => {
 render(<Page />);
 const button = await screen.findByRole("button", { name: "Retry Wise payouts" });
 rows = [{ ...cycle, dispatchPending: false, canRetryWiseBatch: false }];
 fireEvent.click(button);
 await waitFor(() => expect(screen.queryByText("Wise retry queued")).not.toBeInTheDocument());
 expect(screen.queryByRole("button", { name: "Retry Wise payouts" })).not.toBeInTheDocument();
 expect(screen.queryByText("Paid")).not.toBeInTheDocument();
});
it("serializes rapid retry clicks while the acknowledgement is pending", async () => {
 render(<Page />);
 const button = await screen.findByRole("button", { name: "Retry Wise payouts" });
 let finish!: (response: Response) => void;
 calls.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
 fireEvent.click(button); fireEvent.click(button);
 expect(calls.mock.calls.filter(([u]) => u.endsWith("/retry-wise-batch"))).toHaveLength(1);
 finish(retryResponse);
 await screen.findByText("Wise retry queued");
});
it("keeps unknown retry locked when the requested status refresh fails", async () => {
 retryResponse = json({}); render(<Page />);
 fireEvent.click(await screen.findByRole("button", { name: "Retry Wise payouts" }));
 await screen.findByText("Wise retry status unknown");
 calls.mockImplementationOnce(async () => json({ error: "Unavailable" }, 503));
 fireEvent.click(screen.getByRole("button", { name: "Refresh payout status" }));
 await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Failed to load pay cycles"));
 expect(screen.queryByRole("button", { name: "Retry Wise payouts" })).not.toBeInTheDocument();
});

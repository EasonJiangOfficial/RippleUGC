// @vitest-environment jsdom
/**
 * Brand Payments page — capture-anchored payday snapshot option (test 15).
 *
 * On/after payday (now >= periodEnd) an OPEN cycle shows a checked-by-default
 * "Count views through now" option; snapshotting then POSTs
 * { includeThroughCapture: true }. Mid-cycle (now < periodEnd) the option is
 * ABSENT and the POST is { includeThroughCapture: false } (legacy). The #762
 * wrong-cycle guardrail still intercepts FIRST, and the capture flag flows
 * through its primary/secondary routing.
 *
 * Brand-generic: no Axle-specific ids/copy — a plain program campaign.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ToastProvider } from "@/lib/toast-context";
import { ToastWrapper } from "@/components/ui/ToastWrapper";
import BrandPaymentsPage from "@/app/brand/payments/page";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(tag, function Motion({ children, ...props }: Record<string, unknown>) {
        const { initial: _i, animate: _a, exit: _e, transition: _t, whileHover: _wh, whileTap: _wt, layout: _l, ...rest } = props as Record<string, unknown>;
        return React.createElement(tag, rest, children as never);
      });
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, key: string) => passthrough(String(key)) }),
  };
});

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
}
interface Cycle {
  id: string;
  campaignId: string;
  frequency: string;
  periodStart: string;
  periodEnd: string;
  status: string;
  totalAmount: number;
  totalOwed: number;
  closedAt: string | null;
  campaign: { name: string; color: string };
  entries: unknown[];
  latestViewSnapshot: null;
}

const NOW = new Date("2026-07-10T15:00:00.000Z");

function makeCycle(over: Partial<Cycle> & { id: string }): Cycle {
  return {
    campaignId: "camp-1",
    frequency: "MONTHLY",
    periodStart: "2026-06-30T00:00:00.000Z",
    periodEnd: "2026-07-10T00:00:00.000Z",
    status: "OPEN",
    totalAmount: 0,
    totalOwed: 0,
    closedAt: null,
    campaign: { name: "Program", color: "#3b82f6" },
    entries: [],
    latestViewSnapshot: null,
    ...over,
  };
}

// A payday cycle: periodEnd (Jul 10 00:00) is before NOW (Jul 10 15:00).
const PAYDAY_CYCLE = makeCycle({ id: "cycle-payday", periodEnd: "2026-07-10T00:00:00.000Z" });
const PAYDAY_RANGE = "Jun 30 to Jul 10, 2026";
// A mid-cycle cycle: periodEnd (Jul 31) is AFTER NOW.
const MIDCYCLE = makeCycle({ id: "cycle-mid", periodStart: "2026-07-05T00:00:00.000Z", periodEnd: "2026-07-31T00:00:00.000Z" });
const MID_RANGE = "Jul 5 to Jul 31, 2026";

let fetchCalls: RecordedCall[];
let payCyclesList: Cycle[];

function stubFetch() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    let body: unknown = undefined;
    if (typeof init?.body === "string") {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }
    fetchCalls.push({ url, method, body });
    const json = (b: unknown) => ({ ok: true, json: async () => b }) as unknown as Response;
    if (url.startsWith("/api/brand/campaigns")) return json([{ id: "camp-1", name: "Program", payCycleFrequency: null, isProgramCampaign: true }]);
    if (url.startsWith("/api/brand/campaign")) return json({});
    if (url.startsWith("/api/brand/payments")) return json({ payments: [], summary: { totalPaid: 0, totalPending: 0, totalFailed: 0 } });
    if (/\/api\/brand\/pay-cycles\/[^/]+\/roster$/.test(url)) return json({ cycle: { id: "x" }, mode: "live", creators: [] });
    if (/\/api\/brand\/pay-cycles\/[^/]+\/snapshot$/.test(url)) return json({ id: "snap", totalViews: 0, totalOwed: 0 });
    if (url.startsWith("/api/brand/pay-cycles")) return json(payCyclesList);
    if (url.startsWith("/api/stripe/connect/funding-source/balance")) return json({ available: false });
    return json({});
  });
}

function renderPage() {
  return render(
    <ToastProvider>
      <ToastWrapper />
      <BrandPaymentsPage />
    </ToastProvider>,
  );
}

async function expandCycleRow(rangeText: string) {
  const matches = await screen.findAllByText(rangeText);
  const toggle = matches.map((el) => el.closest("button")).find(Boolean);
  if (!toggle) throw new Error(`No row toggle for "${rangeText}"`);
  fireEvent.click(toggle);
}
const snapshotButton = () => screen.getByRole("button", { name: /snapshot views now/i });
const snapshotCalls = () => fetchCalls.filter((c) => c.method === "POST" && /\/snapshot$/.test(c.url));

beforeEach(() => {
  fetchCalls = [];
  vi.setSystemTime(NOW);
  vi.stubGlobal("fetch", stubFetch());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("BrandPaymentsPage — capture-anchored payday option (test 15)", () => {
  it("payday OPEN cycle: 'Count views through now' renders CHECKED and snapshot POSTs includeThroughCapture:true", async () => {
    payCyclesList = [PAYDAY_CYCLE];
    renderPage();
    await expandCycleRow(PAYDAY_RANGE);

    const checkbox = screen.getByRole("checkbox", { name: /count views through now/i });
    expect((checkbox as HTMLInputElement).checked).toBe(true);

    fireEvent.click(snapshotButton());
    await waitFor(() => expect(snapshotCalls()).toHaveLength(1));
    expect(snapshotCalls()[0].url).toBe(`/api/brand/pay-cycles/${PAYDAY_CYCLE.id}/snapshot`);
    expect(snapshotCalls()[0].body).toEqual({ includeThroughCapture: true });
  });

  it("unchecking the option sends includeThroughCapture:false", async () => {
    payCyclesList = [PAYDAY_CYCLE];
    renderPage();
    await expandCycleRow(PAYDAY_RANGE);

    fireEvent.click(screen.getByRole("checkbox", { name: /count views through now/i }));
    fireEvent.click(snapshotButton());
    await waitFor(() => expect(snapshotCalls()).toHaveLength(1));
    expect(snapshotCalls()[0].body).toEqual({ includeThroughCapture: false });
  });

  it("mid-cycle OPEN cycle: NO option, and snapshot POSTs includeThroughCapture:false (legacy)", async () => {
    payCyclesList = [MIDCYCLE];
    renderPage();
    await expandCycleRow(MID_RANGE);

    expect(screen.queryByRole("checkbox", { name: /count views through now/i })).toBeNull();

    fireEvent.click(snapshotButton());
    await waitFor(() => expect(snapshotCalls()).toHaveLength(1));
    expect(snapshotCalls()[0].body).toEqual({ includeThroughCapture: false });
  });

  it("#762 wrong-cycle guard still intercepts FIRST; primary routes the capture flag to the suggested cycle", async () => {
    // Brand-new top cycle T (started this morning, future end → mid-cycle) traps
    // to the completed payday cycle O below it.
    const T = makeCycle({ id: "cycle-t", periodStart: "2026-07-10T00:00:00.000Z", periodEnd: "2026-07-20T00:00:00.000Z" });
    const O = makeCycle({ id: "cycle-o", periodStart: "2026-06-30T00:00:00.000Z", periodEnd: "2026-07-09T00:00:00.000Z", totalOwed: 500 });
    payCyclesList = [T, O];
    renderPage();
    await expandCycleRow("Jul 10 to Jul 20, 2026");
    fireEvent.click(snapshotButton());

    // Guard intercepts — no POST yet.
    expect(await screen.findByText("Wrong cycle?")).toBeTruthy();
    expect(snapshotCalls()).toHaveLength(0);

    // Snapshot the SUGGESTED (payday) cycle O instead → capture flag applies to O.
    fireEvent.click(screen.getByRole("button", { name: "Snapshot Jun 30 to Jul 9, 2026 instead" }));
    await waitFor(() => expect(snapshotCalls()).toHaveLength(1));
    expect(snapshotCalls()[0].url).toBe(`/api/brand/pay-cycles/${O.id}/snapshot`);
    expect(snapshotCalls()[0].body).toEqual({ includeThroughCapture: true });
  });
});

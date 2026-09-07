// @vitest-environment jsdom
/**
 * PaymentsCreatorRoster — view-freshness banner + per-account refresh loop
 * (test 14b). The roster surfaces how stale the COUNTED views are so a brand
 * refreshes before snapshotting a payday cycle:
 *
 *  - the banner rolls up the OLDEST (min) viewsSyncedAt across creators WITH
 *    connected accounts; a creator with accounts but a null watermark forces
 *    the STALE state (never-stamped == unknown freshness);
 *  - >6h old (or any null) → warning-toned stale styling + "refresh before you
 *    snapshot" warning; ≤6h → neutral styling, no warning;
 *  - creators with NO connected accounts contribute nothing and, when nobody
 *    has an account, the banner is absent entirely;
 *  - "Refresh views" fires ONE refresh-views POST per in-lens account id (the
 *    serverless-timeout-safe loop), body { accountId }, then refetches the
 *    roster. A thrown/blocked account never aborts the remaining accounts —
 *    and every per-account result is tallied into a NEVER-silent outcome line
 *    (ok / rate-limited / not found / failed, parsing the route's `code`
 *    taxonomy) with distinct "try again in ~an hour" copy for rate limits;
 *  - the banner names the creator anchoring the MIN rollup ("(oldest: X)").
 *
 * Timestamps are relative to real Date.now() (no fake timers) so the async
 * refresh loop + Testing-Library waitFor cooperate; the 30m/7h/10h deltas are
 * coarse enough to be immune to millisecond drift.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

const state = vi.hoisted(() => ({
  readOnly: false,
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, layout, ...rest } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(String(tag)) }),
  };
});

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: state.readOnly, viewingName: null }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => state.toast,
}));

import { PaymentsCreatorRoster } from "@/components/brand/PaymentsCreatorRoster";

const CYCLE = {
  id: "cycle-open",
  status: "OPEN",
  periodStart: "2026-06-30T00:00:00.000Z",
  periodEnd: "2026-07-10T00:00:00.000Z",
  campaign: { name: "Program" },
};

const agoIso = (ms: number) => new Date(Date.now() - ms).toISOString();
const MIN = 60 * 1000;
const HOUR = 60 * MIN;

function rc(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "creator-a",
    name: "Alice",
    image: null,
    accounts: [{ id: "acc-a1", platform: "INSTAGRAM", username: "alice_ig" }],
    videoCount: 2,
    totalViews: 120000,
    basePay: 50,
    bonusPay: 100,
    cpmPay: 0,
    totalPay: 100,
    payoutStatus: "UNPAID",
    hasEntry: false,
    viewsSyncedAt: null as string | null,
    ...over,
  };
}

/**
 * Install a fetch stub. `rosterFactory` returns the roster payload; refresh-views
 * POSTs are recorded and, unless the accountId is in `throwOn` (network throw)
 * or `failWith` (non-ok HTTP response with the route's { error, code } body),
 * answered ok.
 */
function installFetch(
  rosterFactory: () => unknown,
  opts: {
    throwOn?: Set<string>;
    failWith?: Record<string, { status: number; code?: string }>;
  } = {},
) {
  const calls: { url: string; method: string; body: Record<string, unknown> | null }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ url, method, body });
    const u = new URL(url, "http://localhost");
    const ok = (payload: unknown, status = 200) =>
      new Response(JSON.stringify(payload), { status });
    if (/\/api\/brand\/pay-cycles\/[^/]+\/refresh-views$/.test(u.pathname)) {
      const accountId = String(body?.accountId ?? "");
      if (opts.throwOn?.has(accountId)) throw new Error("network boom");
      const fail = opts.failWith?.[accountId];
      if (fail) {
        return ok(
          { error: "nope", ...(fail.code ? { code: fail.code } : {}) },
          fail.status,
        );
      }
      return ok({ updatedPosts: 1, viewsSyncedAt: new Date().toISOString() });
    }
    if (/\/api\/brand\/pay-cycles\/[^/]+\/roster$/.test(u.pathname)) {
      return ok(rosterFactory());
    }
    return ok({ error: "unexpected" }, 500);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls };
}

type RecordedCall = { url: string; method: string; body: Record<string, unknown> | null };
const banner = () => screen.queryByTestId("views-freshness");
const refreshBtn = () => screen.getByRole("button", { name: /refresh views/i });
const refreshPosts = (calls: RecordedCall[]) =>
  calls.filter((c) => c.method === "POST" && /\/refresh-views$/.test(c.url));

beforeEach(() => {
  vi.clearAllMocks();
  state.readOnly = false;
});

describe("PaymentsCreatorRoster — view-freshness banner", () => {
  it("FRESH (all watermarks ≤6h): neutral banner, real 'last refreshed' text, NO stale warning", async () => {
    installFetch(() => ({
      cycle: { id: "cycle-open" },
      mode: "live",
      creators: [
        rc({ viewsSyncedAt: agoIso(30 * MIN) }),
        rc({ id: "creator-b", name: "Bob", accounts: [{ id: "acc-b1", platform: "TIKTOK", username: "bob_tt" }], viewsSyncedAt: agoIso(2 * HOUR) }),
      ],
    }));
    render(<PaymentsCreatorRoster cycle={CYCLE} />);

    const el = await screen.findByTestId("views-freshness");
    // Oldest of {30m, 2h} is 2h → "2h ago", anchored by NAME so the min
    // rollup is legible (Bob holds the min watermark).
    expect(within(el).getByText(/views last refreshed 2h ago/i)).toBeInTheDocument();
    expect(within(el).getByText(/\(oldest: Bob\)/i)).toBeInTheDocument();
    // Not stale: no warning tone, no "refresh before you snapshot" warning.
    // RIPPLE x LINEAR redesign: the stale tone is the --color-warning token
    // now (it was a raw Tailwind amber that never flipped with the theme).
    // Same property under test, token vocabulary.
    expect(el.className).not.toContain("color-warning");
    expect(screen.queryByText(/refresh before you snapshot/i)).toBeNull();
    expect(refreshBtn()).toBeEnabled();
  });

  it("STALE (oldest >6h): warn-pigment frame + warning; the OLDEST watermark wins over a fresh one", async () => {
    installFetch(() => ({
      cycle: { id: "cycle-open" },
      mode: "live",
      creators: [
        rc({ viewsSyncedAt: agoIso(1 * HOUR) }), // fresh
        rc({ id: "creator-b", name: "Bob", accounts: [{ id: "acc-b1", platform: "TIKTOK", username: "bob_tt" }], viewsSyncedAt: agoIso(10 * HOUR) }), // stale
      ],
    }));
    render(<PaymentsCreatorRoster cycle={CYCLE} />);

    const el = await screen.findByTestId("views-freshness");
    // Min(1h, 10h) = 10h → the stale one is surfaced, not the fresh one —
    // and the banner NAMES the creator holding the min (Bob), so an operator
    // can see the rollup is anchored to one laggard, not a broken refresh.
    expect(within(el).getByText(/views last refreshed 10h ago/i)).toBeInTheDocument();
    expect(within(el).getByText(/\(oldest: Bob\)/i)).toBeInTheDocument();
    expect(within(el).queryByText(/1h ago/i)).toBeNull();
    expect(el.className).toContain("color-warning");
    expect(within(el).getByText(/refresh before you snapshot/i)).toBeInTheDocument();
  });

  it("NULL-SAFE: a creator WITH accounts but a null watermark forces stale + 'haven't been refreshed yet'", async () => {
    installFetch(() => ({
      cycle: { id: "cycle-open" },
      mode: "live",
      creators: [rc({ viewsSyncedAt: null })],
    }));
    render(<PaymentsCreatorRoster cycle={CYCLE} />);

    const el = await screen.findByTestId("views-freshness");
    expect(within(el).getByText(/views haven't been refreshed yet/i)).toBeInTheDocument();
    expect(el.className).toContain("color-warning");
    expect(within(el).getByText(/refresh before you snapshot/i)).toBeInTheDocument();
  });

  it("NULL among timestamps: any never-stamped account keeps the roster STALE even if others are fresh", async () => {
    installFetch(() => ({
      cycle: { id: "cycle-open" },
      mode: "live",
      creators: [
        rc({ viewsSyncedAt: agoIso(10 * MIN) }), // fresh
        rc({ id: "creator-b", name: "Bob", accounts: [{ id: "acc-b1", platform: "TIKTOK", username: "bob_tt" }], viewsSyncedAt: null }), // never stamped
      ],
    }));
    render(<PaymentsCreatorRoster cycle={CYCLE} />);

    const el = await screen.findByTestId("views-freshness");
    // oldest is the fresh 10m (null contributes no timestamp) but sawNull → stale.
    expect(within(el).getByText(/views last refreshed 10m ago/i)).toBeInTheDocument();
    expect(el.className).toContain("color-warning");
    expect(within(el).getByText(/refresh before you snapshot/i)).toBeInTheDocument();
  });

  it("NO accounts anywhere: the freshness banner is absent entirely", async () => {
    installFetch(() => ({
      cycle: { id: "cycle-open" },
      mode: "live",
      creators: [rc({ accounts: [], viewsSyncedAt: null })],
    }));
    render(<PaymentsCreatorRoster cycle={CYCLE} />);

    // The creator row still renders...
    expect(await screen.findByText("Alice")).toBeInTheDocument();
    // ...but with no account there is nothing to refresh, so no banner.
    expect(banner()).toBeNull();
  });

  it("read-only (impersonation) disables the Refresh button", async () => {
    state.readOnly = true;
    installFetch(() => ({
      cycle: { id: "cycle-open" },
      mode: "live",
      creators: [rc({ viewsSyncedAt: agoIso(10 * HOUR) })],
    }));
    render(<PaymentsCreatorRoster cycle={CYCLE} />);

    await screen.findByTestId("views-freshness");
    expect(refreshBtn()).toBeDisabled();
  });
});

describe("PaymentsCreatorRoster — refresh-views loop", () => {
  it("POSTs one refresh-views per in-lens account id (body { accountId }) then refetches the roster", async () => {
    const { calls } = installFetch(() => ({
      cycle: { id: "cycle-open" },
      mode: "live",
      creators: [
        rc({
          accounts: [
            { id: "acc-a1", platform: "INSTAGRAM", username: "alice_ig" },
            { id: "acc-a2", platform: "TIKTOK", username: "alice_tt" },
          ],
          viewsSyncedAt: agoIso(10 * HOUR),
        }),
        rc({
          id: "creator-b",
          name: "Bob",
          accounts: [{ id: "acc-b1", platform: "TIKTOK", username: "bob_tt" }],
          viewsSyncedAt: agoIso(10 * HOUR),
        }),
      ],
    }));
    render(<PaymentsCreatorRoster cycle={CYCLE} />);
    await screen.findByTestId("views-freshness");

    const rosterGetsBefore = calls.filter((c) => c.method === "GET" && /\/roster$/.test(c.url)).length;
    fireEvent.click(refreshBtn());

    await waitFor(() => expect(refreshPosts(calls)).toHaveLength(3));
    const posts = refreshPosts(calls);
    expect(posts.every((c) => c.url === `/api/brand/pay-cycles/${CYCLE.id}/refresh-views`)).toBe(true);
    expect(posts.map((c) => c.body?.accountId).sort()).toEqual(["acc-a1", "acc-a2", "acc-b1"]);

    // After the loop the roster is refetched so freshness/owed reflect new views.
    await waitFor(() => {
      const after = calls.filter((c) => c.method === "GET" && /\/roster$/.test(c.url)).length;
      expect(after).toBeGreaterThan(rosterGetsBefore);
    });

    // The ok path is NOT silent either: a success outcome line appears.
    const outcome = await screen.findByTestId("refresh-outcome");
    expect(outcome).toHaveTextContent(/refreshed 3 accounts/i);
  });

  /**
   * ⚠️ REGRESSION GUARD (#1519 → ticket 384bf947). One chip can stand for
   * several live rows collapsed to a single handle. Refreshing only the
   * visible survivor left the hidden row's counted views permanently
   * unrefreshable from this screen.
   */
  it("POSTs every id behind a COLLAPSED chip, not just the visible one", async () => {
    const { calls } = installFetch(() => ({
      cycle: { id: "cycle-open" },
      mode: "live",
      creators: [
        rc({
          accounts: [
            {
              id: "pfm",
              platform: "INSTAGRAM",
              username: "alice_ig",
              refreshIds: ["pfm", "outstand"],
            },
          ],
          viewsSyncedAt: agoIso(10 * HOUR),
        }),
      ],
    }));
    render(<PaymentsCreatorRoster cycle={CYCLE} />);
    await screen.findByTestId("views-freshness");
    fireEvent.click(refreshBtn());

    await waitFor(() => expect(refreshPosts(calls)).toHaveLength(2));
    expect(
      refreshPosts(calls)
        .map((c) => c.body?.accountId)
        .sort(),
    ).toEqual(["outstand", "pfm"]);
  });

  it("a thrown/blocked account does NOT abort the loop — every account is still attempted", async () => {
    const { calls } = installFetch(
      () => ({
        cycle: { id: "cycle-open" },
        mode: "live",
        creators: [
          rc({
            accounts: [
              { id: "acc-a1", platform: "INSTAGRAM", username: "alice_ig" },
              { id: "acc-a2", platform: "TIKTOK", username: "alice_tt" },
            ],
            viewsSyncedAt: agoIso(10 * HOUR),
          }),
          rc({
            id: "creator-b",
            name: "Bob",
            accounts: [{ id: "acc-b1", platform: "TIKTOK", username: "bob_tt" }],
            viewsSyncedAt: agoIso(10 * HOUR),
          }),
        ],
      }),
      { throwOn: new Set(["acc-a2"]) },
    );
    render(<PaymentsCreatorRoster cycle={CYCLE} />);
    await screen.findByTestId("views-freshness");

    fireEvent.click(refreshBtn());

    // All three accounts are attempted even though acc-a2's request threw.
    await waitFor(() => expect(refreshPosts(calls)).toHaveLength(3));
    expect(refreshPosts(calls).map((c) => c.body?.accountId).sort()).toEqual([
      "acc-a1",
      "acc-a2",
      "acc-b1",
    ]);
    // The component survives and the banner is still present — and the thrown
    // account is REPORTED, not swallowed (the old bare catch{} hid it).
    expect(banner()).not.toBeNull();
    const outcome = await screen.findByTestId("refresh-outcome");
    expect(outcome).toHaveTextContent(/refreshed 2 of 3 accounts/i);
    expect(outcome).toHaveTextContent(/1 failed/i);
  });

  it("NEVER silent on failure: 429/500/404 responses are tallied into the outcome line with rate-limit copy", async () => {
    const { calls } = installFetch(
      () => ({
        cycle: { id: "cycle-open" },
        mode: "live",
        creators: [
          rc({
            accounts: [
              { id: "acc-ok", platform: "INSTAGRAM", username: "alice_ig" },
              { id: "acc-429", platform: "TIKTOK", username: "alice_tt" },
            ],
            viewsSyncedAt: agoIso(10 * HOUR),
          }),
          rc({
            id: "creator-b",
            name: "Bob",
            accounts: [
              { id: "acc-500", platform: "TIKTOK", username: "bob_tt" },
              { id: "acc-404", platform: "INSTAGRAM", username: "bob_ig" },
            ],
            viewsSyncedAt: agoIso(10 * HOUR),
          }),
        ],
      }),
      {
        failWith: {
          // Provider rate limit (route taxonomy) — and a route-cap 429 with
          // no code would land in the same bucket via the status check.
          "acc-429": { status: 429, code: "PROVIDER_RATE_LIMITED" },
          "acc-500": { status: 500, code: "SYNC_FAILED" },
          "acc-404": { status: 404, code: "ACCOUNT_NOT_FOUND" },
        },
      },
    );
    render(<PaymentsCreatorRoster cycle={CYCLE} />);
    await screen.findByTestId("views-freshness");

    fireEvent.click(refreshBtn());

    // Every account is attempted despite the failures (loop never aborts).
    await waitFor(() => expect(refreshPosts(calls)).toHaveLength(4));

    // The outcome line surfaces the partial result with per-bucket counts…
    const outcome = await screen.findByTestId("refresh-outcome");
    expect(outcome).toHaveTextContent(/refreshed 1 of 4 accounts/i);
    expect(outcome).toHaveTextContent(/1 rate-limited/i);
    expect(outcome).toHaveTextContent(/1 failed/i);
    expect(outcome).toHaveTextContent(/1 not found/i);
    // …and distinguishes rate-limiting ("wait ~an hour" — the route cap is
    // 5/hour/account) from hard failures.
    expect(outcome).toHaveTextContent(/about an hour/i);
  });

  it("a route-cap 429 WITHOUT a code field still counts as rate-limited (status fallback)", async () => {
    installFetch(
      () => ({
        cycle: { id: "cycle-open" },
        mode: "live",
        creators: [rc({ viewsSyncedAt: agoIso(10 * HOUR) })],
      }),
      // The route's own 5/hour cap responds 429 with { error } and NO code.
      { failWith: { "acc-a1": { status: 429 } } },
    );
    render(<PaymentsCreatorRoster cycle={CYCLE} />);
    await screen.findByTestId("views-freshness");

    fireEvent.click(refreshBtn());

    const outcome = await screen.findByTestId("refresh-outcome");
    expect(outcome).toHaveTextContent(/refreshed 0 of 1 accounts/i);
    expect(outcome).toHaveTextContent(/1 rate-limited/i);
    expect(outcome).toHaveTextContent(/about an hour/i);
  });
});

// @vitest-environment jsdom
/**
 * StepAccounts (wizard Step 5) — the connect-attach loop fix.
 *
 * Regression coverage for the P1 loop: a creator with a PRE-EXISTING account
 * row connecting in the new-campaign wizard looped forever because the wizard's
 * post-connect poll called sync-from-pfm with NO attach params (passive → bound
 * nothing) and broke only when a BRAND-NEW account id appeared (a reconnect
 * reuses the row id). This asserts the poll now (1) attaches with explicit
 * campaign params, (2) breaks when the campaign gains the platform even for a
 * reused id, (3) renders an explicit "bound elsewhere" state, and (4) flips the
 * card to Connected on success.
 *
 * Real timers (the util's real popup-closed poll); window.open spied; the OAuth
 * completion is delivered via a window `focus` event (one of the trio the
 * component listens for), which triggers the reconcile poll.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";

vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  const cache = new Map<PropertyKey, React.FC<{ children?: React.ReactNode }>>();
  return {
    motion: new Proxy(
      {},
      {
        get: (_t, key) => {
          let comp = cache.get(key);
          if (!comp) {
            comp = ({ children }: { children?: React.ReactNode }) =>
              ReactMod.createElement("div", {}, children);
            cache.set(key, comp);
          }
          return comp;
        },
      },
    ),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

import { StepAccounts } from "@/components/onboarding/StepAccounts";

type StepProps = React.ComponentProps<typeof StepAccounts>;
const campaign = { id: "camp_1", name: "Test Campaign" } as unknown as StepProps["campaign"];

interface Acct {
  id: string;
  platform: string;
  username: string;
}

/**
 * Campaign GET returns `current` accounts; an ATTACH sync-from-pfm call swaps
 * `current` to `after` (the attach landed) and returns `sync`. A param-less
 * (passive) sync leaves `current` untouched — proving the wizard now attaches.
 */
function installFetch(opts: {
  before?: Acct[];
  after?: Acct[];
  sync?: Record<string, unknown>;
}) {
  const before = opts.before ?? [];
  const after = opts.after ?? before;
  const sync = opts.sync ?? { created: [], updated: [], total: 0 };
  let current = before;
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/accounts/sync-from-pfm")) {
      if (url.includes("attach=true")) current = after;
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(sync),
      } as unknown as Response);
    }
    if (url.includes("/api/campaigns/")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ connectedAccounts: current }),
      } as unknown as Response);
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({}),
    } as unknown as Response);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Click Connect <platform>, confirm the warmed-up warning, deliver the signal. */
async function connectAndSignal(platform: RegExp) {
  fireEvent.click(await screen.findByRole("button", { name: platform }));
  fireEvent.click(await screen.findByRole("button", { name: /I understand/i }));
  await screen.findByText(/finish in the popup window/i);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
}

function syncAttachCalls(fetchMock: ReturnType<typeof installFetch>) {
  return fetchMock.mock.calls.filter(
    (c) =>
      String(c[0]).includes("/api/accounts/sync-from-pfm") &&
      String(c[0]).includes("attach=true"),
  );
}

describe("StepAccounts — connect-attach loop fix", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("post-connect poll attaches with explicit campaign params and breaks on platform-present for a REUSED row id NEWLY bound to this campaign", async () => {
    // #838's actual bug: a PRE-EXISTING account row (id "ig1" — e.g.
    // previously orphaned or on another campaign) reconnects into THIS
    // (brand-new, zero-accounts) wizard campaign. The row id isn't new, but
    // it's the FIRST time it appears in *this* campaign's connectedAccounts —
    // R4's snapshot-based predicate (added on top of this fix) still resolves
    // this correctly: "ig1" wasn't in the poll's starting snapshot (this
    // campaign had zero accounts), so its appearance in `next` counts as
    // done. Before #838, the predicate required a BRAND-NEW account id and
    // never fired for a reused one — this pins that it still doesn't
    // regress under R4's stricter, snapshot-based check.
    const reused: Acct = { id: "ig1", platform: "INSTAGRAM", username: "creator" };
    const popup = { closed: false } as unknown as Window & { closed: boolean };
    vi.spyOn(window, "open").mockReturnValue(popup as Window);
    const fetchMock = installFetch({ before: [], after: [reused] });

    render(<StepAccounts campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />);

    // Nothing connected yet on this campaign → plain "Connect Instagram".
    await screen.findByRole("button", { name: /^Connect Instagram/i });
    await connectAndSignal(/^Connect Instagram/i);

    // The spinner clears well within the poll cap (10×3s) → the poll BROKE on
    // the reused id newly appearing, not on a brand-new-id-only check.
    await waitFor(
      () =>
        expect(
          screen.queryByText(/finish in the popup window/i),
        ).not.toBeInTheDocument(),
      { timeout: 4_000 },
    );

    const attachCalls = syncAttachCalls(fetchMock);
    // Fix 1: explicit attach params (the campaign page's params), not passive.
    expect(
      attachCalls.some(
        (c) =>
          String(c[0]).includes("attach=true") &&
          String(c[0]).includes("platform=instagram") &&
          String(c[0]).includes("campaignId=camp_1"),
      ),
    ).toBe(true);
    // Fix 3a: broke early — one attach attempt, not ten.
    expect(attachCalls.length).toBeLessThanOrEqual(2);
    await screen.findByText("@creator");
  });

  it("R4: does NOT resolve on the OLD account when connecting ANOTHER account of the same platform — waits for the truly NEW one", async () => {
    // THE R4 BUG: the campaign already has an Instagram account ("ig-old")
    // bound BEFORE this connect attempt starts. The user clicks "Connect
    // another Instagram" to add a SECOND, DIFFERENT account. The buggy
    // predicate (`next.some(platform match)`, no id check) resolved
    // INSTANTLY on attempt 1 because "ig-old" already satisfied it — the
    // poll never waited for the actual new account to land. This proves the
    // fixed predicate ignores "ig-old" (present in the starting snapshot)
    // and only resolves once "ig-new" (NOT in the snapshot) appears.
    const old: Acct = { id: "ig-old", platform: "INSTAGRAM", username: "oldcreator" };
    const fresh: Acct = { id: "ig-new", platform: "INSTAGRAM", username: "newcreator" };
    const popup = { closed: false } as unknown as Window & { closed: boolean };
    vi.spyOn(window, "open").mockReturnValue(popup as Window);

    // Step through attempts: attempt 1 (and the mount-time passive sync)
    // still shows only the old account; the NEW account lands starting
    // attempt 2 — simulating the real async reconcile-then-scrape lag.
    let campaignFetchCount = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/accounts/sync-from-pfm")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ created: [], updated: [], total: 0 }),
        } as unknown as Response);
      }
      if (url.includes("/api/campaigns/")) {
        campaignFetchCount += 1;
        // Calls 1 (mount) and 2 (poll baseline snapshot) and 3 (post-attach
        // check on attempt 1) all see only the old account; call 4+ (attempt
        // 2 onward) sees both.
        const accounts = campaignFetchCount <= 3 ? [old] : [old, fresh];
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ connectedAccounts: accounts }),
        } as unknown as Response);
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({}),
      } as unknown as Response);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<StepAccounts campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />);
    await screen.findByRole("button", { name: /Connect another Instagram/i });
    await connectAndSignal(/Connect another Instagram/i);

    // Must NOT resolve immediately on the old account alone — the new
    // account only appears from the 2nd poll iteration (~3s) onward.
    expect(
      screen.queryByText(/finish in the popup window/i),
    ).toBeInTheDocument();

    // Eventually resolves once the truly new account appears.
    await waitFor(
      () => expect(screen.queryByText("@newcreator")).toBeInTheDocument(),
      { timeout: 8_000 },
    );
    expect(
      screen.queryByText(/finish in the popup window/i),
    ).not.toBeInTheDocument();
    // Both accounts render — the old one was never dropped, just not
    // mistaken for "done" on its own.
    expect(screen.getByText("@oldcreator")).toBeInTheDocument();
  }, 12_000);

  it("renders the explicit 'already connected to <campaign>' state on a bound_elsewhere outcome (no auto-move)", async () => {
    const popup = { closed: false } as unknown as Window & { closed: boolean };
    vi.spyOn(window, "open").mockReturnValue(popup as Window);
    installFetch({
      before: [],
      after: [], // never attaches to THIS campaign — it's in use elsewhere
      sync: {
        created: [],
        updated: [],
        total: 0,
        // campaignId is a REQUIRED field of BoundElsewhereOutcome (see
        // lib/providers/pfm-reconcile.ts) — always populated in production.
        // Included here so this fixture matches the real API contract that
        // parseBoundElsewhere (lib/oauth-connect-helpers.ts) validates.
        boundElsewhere: [
          { platform: "INSTAGRAM", campaignId: "camp-growth", campaignName: "Growth Push" },
        ],
      },
    });

    render(<StepAccounts campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />);
    await connectAndSignal(/Connect Instagram/i);

    // Explicit state instead of a silent no-op loop; never auto-moved.
    await screen.findByText(/already connected to “Growth Push”/i);
    expect(
      screen.queryByText(/finish in the popup window/i),
    ).not.toBeInTheDocument();
  });

  it("flips the card to Connected once the account attaches to this campaign", async () => {
    const popup = { closed: false } as unknown as Window & { closed: boolean };
    vi.spyOn(window, "open").mockReturnValue(popup as Window);
    installFetch({
      before: [],
      after: [{ id: "ig_new", platform: "INSTAGRAM", username: "freshcreator" }],
    });

    render(<StepAccounts campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />);
    await connectAndSignal(/Connect Instagram/i);

    await screen.findByText("@freshcreator");
    // The connected chip means the completion predicate flipped.
    expect(screen.getAllByText(/Connected/i).length).toBeGreaterThan(0);
  });
});

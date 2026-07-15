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

  it("post-connect poll attaches with explicit campaign params and breaks on platform-present for a REUSED row id", async () => {
    // The account row already exists + is shown (id "ig1"); a reconnect reuses
    // that id. The old new-id-only break never fired → the poll ran to the cap.
    const existing: Acct = { id: "ig1", platform: "INSTAGRAM", username: "creator" };
    const popup = { closed: false } as unknown as Window & { closed: boolean };
    vi.spyOn(window, "open").mockReturnValue(popup as Window);
    const fetchMock = installFetch({ before: [existing], after: [existing] });

    render(<StepAccounts campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />);

    // The already-connected account is shown → "Connect another" affordance.
    await screen.findByRole("button", { name: /Connect another Instagram/i });
    await connectAndSignal(/Connect another Instagram/i);

    // The spinner clears well within the poll cap (10×3s) → the poll BROKE on
    // platform-present, not new-id (which never appears for a reused row).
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
  });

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
        boundElsewhere: [{ platform: "INSTAGRAM", campaignName: "Growth Push" }],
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

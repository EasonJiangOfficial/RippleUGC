// @vitest-environment jsdom
/**
 * StepAccounts (campaign-creation wizard, Step 5) — connect-completion signal
 * coherence.
 *
 * OWNER-REPORTED BUG: the Instagram card stayed in a CONTRADICTORY state for
 * ~10s after the OAuth popup finished — the header already showed the green
 * "Connected" badge + username chip, yet the body still showed "Connecting…
 * finish in the popup window." Root cause: the poll that clears the
 * "Connecting…" spinner required the newly-connected account to have a
 * BRAND-NEW id relative to a pre-attempt snapshot (the R4 fix for the
 * "connect ANOTHER account" case). When the popup's OAuth flow legitimately
 * completes but returns an ALREADY-linked account (a re-auth), that id is
 * never "new", so the spinner used to grind through the full poll budget
 * (POLL_MAX_ATTEMPTS × POLL_INTERVAL_MS) even though the accounts list
 * already read "Connected" from the very first refresh.
 *
 * These tests pin the fix: a VERIFIED (payload-bearing postMessage/storage)
 * completion signal is itself treated as proof the attempt succeeded, so the
 * id-diff relaxes for a reused id — WITHOUT weakening the original R4 guard
 * (a bare `focus` nudge, carrying no payload, must NOT trigger the same
 * relaxation — see StepAccountsAttachLoop's R4 test for that guard, unchanged
 * by this file). They also cover the two other coherence fixes: an explicit
 * popup FAILURE clears the spinner without polling at all, and the
 * popup-close fallback now does one final catch-up refresh.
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

function installFetch(getAccounts: () => Acct[]) {
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/accounts/sync-from-pfm")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ created: [], updated: [], total: 0 }),
      } as unknown as Response);
    }
    if (url.includes("/api/campaigns/")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ connectedAccounts: getAccounts() }),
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

function syncAttachCalls(fetchMock: ReturnType<typeof installFetch>) {
  return fetchMock.mock.calls.filter(
    (c) =>
      String(c[0]).includes("/api/accounts/sync-from-pfm") &&
      String(c[0]).includes("attach=true"),
  );
}

function campaignFetchCalls(fetchMock: ReturnType<typeof installFetch>) {
  return fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/campaigns/"));
}

async function clickConnect(name: RegExp) {
  fireEvent.click(await screen.findByRole("button", { name }));
  fireEvent.click(await screen.findByRole("button", { name: /I understand/i }));
  await screen.findByText(/finish in the popup window/i);
}

describe("StepAccounts — verified completion signal resolves a REUSED account id promptly", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("clears the spinner promptly when a VERIFIED postMessage success returns the SAME already-linked account (re-auth) — the exact contradictory-state repro", async () => {
    // The campaign ALREADY has "ig-old" connected — the header badge/chip are
    // visible from the very first render, before this attempt even starts.
    const old: Acct = { id: "ig-old", platform: "INSTAGRAM", username: "oldcreator" };
    const popup = { closed: false } as unknown as Window & { closed: boolean };
    vi.spyOn(window, "open").mockReturnValue(popup as Window);
    // The OAuth flow genuinely completes but the provider hands back the SAME
    // account — the campaign's connected-accounts list never gains a new id.
    const fetchMock = installFetch(() => [old]);

    render(<StepAccounts campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />);
    await screen.findByText("@oldcreator");
    await clickConnect(/Connect another Instagram/i);

    // The "Connected" badge is already showing (pre-existing account) — this
    // is the exact contradictory frame the owner reported: Connected +
    // Connecting… simultaneously.
    expect(screen.getAllByText(/Connected/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/finish in the popup window/i)).toBeInTheDocument();

    // Deliver the VERIFIED popup completion signal — no boundElsewhere, no id
    // change possible (the account list mock never produces a new id).
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: { type: "oauth_complete", success: true, platform: "instagram" },
        }),
      );
    });

    // MUST resolve well within a single poll interval — NOT the old
    // full-budget grind (POLL_MAX_ATTEMPTS × POLL_INTERVAL_MS ≈ 15s). Against
    // the pre-fix `!snapshotIds.has(a.id)`-only predicate this never resolves
    // (the id never changes) until the loop exhausts — this assertion times
    // out well before that on unfixed code.
    await waitFor(
      () =>
        expect(
          screen.queryByText(/finish in the popup window/i),
        ).not.toBeInTheDocument(),
      { timeout: 3_000 },
    );

    // Coherent end state: still "Connected", no contradictory spinner.
    expect(screen.getAllByText(/Connected/i).length).toBeGreaterThan(0);
    // The reconcile attach call did fire (server-side bookkeeping still ran).
    expect(syncAttachCalls(fetchMock).length).toBeGreaterThanOrEqual(1);
  });

  it("a bare `focus` nudge (no payload) does NOT get the same relaxation — still waits for a truly NEW id (R4 guard unchanged)", async () => {
    // Regression guard: the fix must not accidentally treat every signal as
    // "confirmed". A payload-less focus event must behave exactly as before.
    const old: Acct = { id: "ig-old", platform: "INSTAGRAM", username: "oldcreator" };
    const popup = { closed: false } as unknown as Window & { closed: boolean };
    vi.spyOn(window, "open").mockReturnValue(popup as Window);
    installFetch(() => [old]);

    render(<StepAccounts campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />);
    await screen.findByText("@oldcreator");
    await clickConnect(/Connect another Instagram/i);

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });

    // Give the poll's first couple of iterations a real chance to run (well
    // under the full budget) — it must STILL be showing, because no new id
    // ever appears and no verified signal ever arrived.
    await new Promise((r) => setTimeout(r, 500));
    expect(screen.getByText(/finish in the popup window/i)).toBeInTheDocument();
  });
});

describe("StepAccounts — an explicit desktop-popup FAILURE clears the spinner without polling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("postMessage {success:false} clears 'Connecting…' immediately and fires ZERO attach/reconcile calls", async () => {
    const popup = { closed: false } as unknown as Window & { closed: boolean };
    vi.spyOn(window, "open").mockReturnValue(popup as Window);
    const fetchMock = installFetch(() => []);

    render(<StepAccounts campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />);
    await clickConnect(/^Connect Instagram/i);

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          data: {
            type: "oauth_complete",
            success: false,
            platform: "instagram",
            errorReason: "instagram_denied",
          },
        }),
      );
    });

    await waitFor(() =>
      expect(
        screen.queryByText(/finish in the popup window/i),
      ).not.toBeInTheDocument(),
    );
    // The failure short-circuits BEFORE runPolling ever starts — no attach
    // reconcile call should have fired for this attempt.
    expect(syncAttachCalls(fetchMock).length).toBe(0);
  });
});

describe("StepAccounts — popup-close fallback does a final catch-up refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("refetches /api/campaigns/:id once more after the popup closes with no prior signal", async () => {
    const popup = { closed: false } as unknown as Window & { closed: boolean };
    vi.spyOn(window, "open").mockReturnValue(popup as Window);
    const fetchMock = installFetch(() => []);

    render(<StepAccounts campaign={campaign} onNext={vi.fn()} onBack={vi.fn()} />);
    await clickConnect(/^Connect Instagram/i);

    const callsBeforeClose = campaignFetchCalls(fetchMock).length;
    expect(callsBeforeClose).toBeGreaterThan(0); // the mount-time reconcile

    // User closes the popup without ever completing OAuth.
    popup.closed = true;

    await waitFor(() =>
      expect(
        screen.queryByText(/finish in the popup window/i),
      ).not.toBeInTheDocument(),
      { timeout: 3_000 },
    );

    await waitFor(() =>
      expect(campaignFetchCalls(fetchMock).length).toBeGreaterThan(callsBeforeClose),
    );
  });
});

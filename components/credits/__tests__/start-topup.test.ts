// @vitest-environment jsdom
/**
 * `startCreditTopup` — the client half of "Buy top-up credits", the one thing
 * every credit refusal state calls.
 *
 * ═══ INVERTED 2026-08-08, NOT DELETED ══════════════════════════════════════
 * This file used to assert that the function POSTs to `/api/credits/topup` and
 * navigates to a Stripe URL. That is no longer the behaviour and the old
 * assertions could not simply be dropped: they were pinning a REAL property
 * (the button is never a dead end), and the reason the behaviour changed is
 * itself worth a test.
 *
 * WHAT CHANGED. Firing the checkout from here sold exactly one pack — 100
 * credits, $100 at `CREDIT_CENTS` — with no choice and no sight of the balance.
 * The creator standing in front of this button is usually a SINGLE-DIGIT number
 * of credits short of one edit. So it now sends them to /credits, which shows
 * the balance, the prices, and every pack this runtime can sell (including the
 * 25-credit Refill that exists for exactly this moment). The sidebar's "Get
 * more credits" button had already been changed to a /credits link; the refusal
 * states had not, and two entry points into one purchase behaved differently.
 *
 * WHAT DID NOT CHANGE, and is what these tests still exist for: it must NEVER
 * be a silent no-op. The original bug was a Buy button that quietly did
 * nothing, so the failure paths are asserted at least as hard as the happy one
 * — including the new one, "there is nothing here to sell", which is why the
 * function still preflights instead of blindly navigating.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { startCreditTopup } from "@/components/credits/start-topup";

const originalLocation = window.location;

/** A runtime that can sell something, to a plan that can spend it. */
const SELLABLE = {
  purchasable: true,
  packs: [
    { id: "refill", name: "Refill", credits: 25, blurb: "" },
    { id: "starter", name: "Starter", credits: 100, blurb: "" },
  ],
};

function stubPacks(body: unknown, ok = true) {
  const fetchMock = vi.fn(async () => ({ ok, json: async () => body }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: { href: "https://app.test/posts/create" },
  });
});

afterEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: originalLocation,
  });
  vi.unstubAllGlobals();
});

describe("startCreditTopup", () => {
  it("sends the creator to /credits rather than straight to one fixed pack", async () => {
    const fetchMock = stubPacks(SELLABLE);

    const res = await startCreditTopup("create");

    expect(res).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith("/api/credits/packs");
    expect(window.location.href).toBe("/credits?from=create");
  });

  it("⛔ NEVER opens a checkout itself — the pack choice belongs to the buyer", async () => {
    // The regression this guards: a one-click $100 charge from a refusal state,
    // for someone who may be 2 credits short. The proof is that the ONLY
    // request made is the read-only packs lookup.
    const fetchMock = stubPacks(SELLABLE);

    await startCreditTopup("create");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const call of fetchMock.mock.calls as unknown as [string, unknown?][]) {
      expect(call[0]).toBe("/api/credits/packs");
      expect(call[1]).toBeUndefined();
    }
    expect(window.location.href).not.toContain("stripe");
  });

  /**
   * ⚠️ `editing` IS LEGACY — it named the standalone /editing board the owner
   * retired. A browser tab holding the previous bundle still sends it, and it
   * must land where a blocked creator actually is: the planner.
   */
  it("maps the retired `editing` origin onto the planner, never onto a dead page", async () => {
    stubPacks(SELLABLE);
    await startCreditTopup("editing");
    expect(window.location.href).toBe("/credits?from=create");
  });

  it("refuses to move when this runtime can sell NOTHING", async () => {
    // No Stripe price configured anywhere. Sending someone to a page that can
    // only tell them no is the dead end this module was written to delete.
    stubPacks({ purchasable: true, packs: [] });

    const res = await startCreditTopup("create");

    expect(res).toEqual({
      ok: false,
      error: "Credit top-ups aren't available yet. Please contact support.",
    });
    expect(window.location.href).toBe("https://app.test/posts/create");
  });

  it("OWNER SPEC Q8 — a plan that cannot spend credits is told, not walked to a shop", async () => {
    stubPacks({ purchasable: false, packs: [] });

    const res = await startCreditTopup("create");

    expect(res.ok).toBe(false);
    // SPEC CHANGE 2026-10-23: the pinned top-up refusal (pinned interface 6).
    if (!res.ok) expect(res.error).toBe("Credit packs come with Pro and Max.");
    expect(window.location.href).toBe("https://app.test/posts/create");
  });

  it("surfaces a message rather than navigating when the lookup fails (non-2xx)", async () => {
    stubPacks({ error: "nope" }, false);

    const res = await startCreditTopup("create");

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/try again/i);
    expect(window.location.href).toBe("https://app.test/posts/create");
  });

  it("returns a message rather than throwing when the request fails outright", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );

    const res = await startCreditTopup("create");

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/try again/i);
    expect(window.location.href).toBe("https://app.test/posts/create");
  });

  it("PROVES THE FAILURE ASSERTIONS ARE NOT VACUOUS: the same stub shape navigates when sellable", async () => {
    // Every refusal above asserts `window.location.href` is UNCHANGED. That is
    // trivially true if the function is broken, so pin that the identical
    // harness does move on the good input.
    stubPacks(SELLABLE);
    await startCreditTopup("create");
    expect(window.location.href).not.toBe("https://app.test/posts/create");
  });
});

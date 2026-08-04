// @vitest-environment jsdom
/**
 * `startCreditTopup` — the client half of "Buy top-up credits".
 *
 * The bug it replaces is a SILENT one: both upsell buttons were dead ends (one
 * had no handler at all, the other pushed to /pricing, which sells
 * subscriptions and can add nothing to a creator already on PRO/MAX). So the
 * assertions here are as much about the FAILURE path as the happy one — a Buy
 * button that quietly does nothing is exactly what shipped before.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { startCreditTopup } from "@/components/credits/start-topup";

const originalLocation = window.location;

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
  it("POSTs to /api/credits/topup and navigates to the Stripe URL", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ url: "https://checkout.stripe.test/cs_1", credits: 100 }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await startCreditTopup("create");

    expect(res).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith("/api/credits/topup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from: "create" }),
    });
    // A full navigation, not router.push — Stripe is another origin.
    expect(window.location.href).toBe("https://checkout.stripe.test/cs_1");
  });

  it("surfaces the server's message when top-ups are not configured (503)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        json: async () => ({ error: "Credit top-ups aren't available yet." }),
      })),
    );

    const res = await startCreditTopup("create");

    expect(res).toEqual({ ok: false, error: "Credit top-ups aren't available yet." });
    expect(window.location.href).toBe("https://app.test/posts/create");
  });

  it("never navigates on a 200 that carries no url", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ url: null }) })),
    );

    const res = await startCreditTopup("create");

    expect(res.ok).toBe(false);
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
  });
});

// @vitest-environment jsdom
/**
 * The per-account "UGC Deal" binding never renders a blank trigger.
 *
 * GET /api/campaigns excludes archived deals, so an account still bound to
 * one has a campaignId that matches no option. The native <select> fell back
 * to its first option; the standard dropdown (owner 2026-10-29: "the ui need
 * to match") shows the bound deal's own name, and "No UGC deal" stays a pick
 * that fires (it is not the current value, so Radix does not swallow it).
 *
 * Harness lifted from AccountsContent.card-status.test.tsx.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { pickOption, selectedText } from "@/__tests__/helpers/select-field";

vi.mock("framer-motion", () => {
  const React = require("react");
  const stableTags: Record<string, unknown> = {};
  const makeTag = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
      const { initial, animate, exit, transition, ...rest } = props;
      return React.createElement(tag, { ...rest, ref });
    });
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => (stableTags[tag] ??= makeTag(tag)) }),
  };
});
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));
vi.mock("@/lib/oauth-popup", () => ({
  launchOAuthWithPopupFallback: () => ({ mode: "popup" as const, window: { closed: false } as Window }),
  isPopupDefinitelyOpen: () => true,
  watchPopupClosed: () => () => {},
}));

import { AccountsContent } from "@/components/accounts/AccountsContent";

const BOUND_TO_ARCHIVED = {
  id: "ca_1",
  platform: "TIKTOK",
  username: "creator",
  provider: "OUTSTAND",
  campaignId: "deal-archived",
  campaign: { id: "deal-archived", name: "Old Launch" },
  mediaCount: 3,
  followersCount: 0,
  tokenExpired: false,
  tokenExpiresAt: null,
  tokenExpiresInDays: null,
  createdAt: "2026-06-16T00:00:00.000Z",
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const patches: Array<{ url: string; body: unknown }> = [];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  patches.length = 0;
});

describe("an account bound to a deal missing from /api/campaigns", () => {
  it("shows the bound deal's name, and No UGC deal still unbinds", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (init?.method && init.method !== "GET") {
          patches.push({ url, body: JSON.parse(String(init.body ?? "{}")) });
          return json({ ok: true });
        }
        if (url.startsWith("/api/user/plan")) return json({ isPro: false });
        if (url.startsWith("/api/accounts/sync-from-pfm")) return json({});
        if (url.startsWith("/api/accounts")) return json([BOUND_TO_ARCHIVED]);
        if (url.startsWith("/api/campaigns")) return json([{ id: "deal-live", name: "Live Deal" }]);
        return new Response("{}", { status: 404 });
      }),
    );
    render(<AccountsContent hideHeading />);
    const trigger = await screen.findByRole("combobox", { name: "UGC Deal" });
    await waitFor(() => expect(selectedText(trigger)).toBe("Old Launch"));

    await pickOption(trigger, /No UGC deal/);
    await waitFor(() => expect(patches.length).toBeGreaterThan(0));
    expect(patches).toContainEqual({ url: "/api/accounts/ca_1", body: { campaignId: null } });
  });
});

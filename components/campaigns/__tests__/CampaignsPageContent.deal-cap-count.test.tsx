// @vitest-environment jsdom
/**
 * The UGC deals page counts the cap the cap's way.
 *
 * Joined brand program replicas never count toward the UGC deal cap
 * (lib/campaign/deal-cap-scope.ts), and joining one is never capped. The page
 * used to count `campaigns.length` (own deals PLUS joined brand replicas) and
 * disabled "New UGC Deal" at that count, which also locked the modal's
 * "Join a UGC deal" tab. It now reads the server's own-deal count from
 * /api/campaigns/limit and never disables the button.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }),
}));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, layoutId, ...rest } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

import { CampaignsPageContent } from "@/components/campaigns/CampaignsPageContent";

const fetchMock = vi.fn();

function campaign(id: string, name: string, brandId: string | null) {
  return {
    id,
    name,
    color: "#2563eb",
    description: null,
    createdAt: new Date().toISOString(),
    brandId,
    masterCampaignId: brandId ? `master-${id}` : null,
    brand: brandId
      ? { id: brandId, brandName: `Brand ${id}`, brandLogo: null, brandColors: null, orgType: "BRAND" }
      : null,
    connectedAccounts: [],
    _count: { scheduledPosts: 0 },
  };
}

/** One own deal and three joined brand replicas. */
const LIST = [
  campaign("own-1", "My Own Deal", null),
  campaign("b-1", "Acme Program", "brand-1"),
  campaign("b-2", "Globex Program", "brand-2"),
  campaign("b-3", "Initech Program", "brand-3"),
];

function jsonResponse(body: unknown) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
}

function stubFetch(limit: unknown | (() => unknown)) {
  fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
    const u = String(url);
    if (init?.method === "DELETE") return jsonResponse({ success: true });
    if (u === "/api/campaigns/limit") {
      return jsonResponse(typeof limit === "function" ? (limit as () => unknown)() : limit);
    }
    if (u.startsWith("/api/campaigns/joinable")) return jsonResponse({ campaigns: [] });
    if (u.startsWith("/api/campaigns") && u.includes("archived=1")) return jsonResponse([]);
    if (u.startsWith("/api/campaigns")) return jsonResponse(LIST);
    return jsonResponse([]);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

describe("CampaignsPageContent · UGC deal cap count", () => {
  it("counts own deals from the server, not the list that includes joined brand replicas", async () => {
    // Lite: cap 3. The list holds 4 rows, but only 1 is the creator's own.
    stubFetch({ used: 1, limit: 3 });
    render(<CampaignsPageContent />);
    await screen.findByText("My Own Deal");

    const used = await screen.findByTestId("campaigns-used");
    expect(used).toHaveTextContent("1/3 UGC deals used");
    expect(screen.queryByText("(limit reached)")).toBeNull();
    expect(screen.getByRole("button", { name: /new ugc deal/i })).toBeEnabled();
  });

  it("at the cap, New UGC Deal still opens the modal on Join a UGC deal", async () => {
    stubFetch({ used: 3, limit: 3 });
    render(<CampaignsPageContent />);
    await screen.findByText("My Own Deal");

    expect(await screen.findByTestId("campaigns-used")).toHaveTextContent("3/3 UGC deals used");
    expect(screen.getByText("(limit reached)")).toBeInTheDocument();

    const button = screen.getByRole("button", { name: /new ugc deal/i });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(await screen.findByRole("dialog", { name: "New UGC Deal" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Join a UGC deal" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("shows no count when the server gave none, rather than counting the list", async () => {
    stubFetch({ limit: 3 });
    render(<CampaignsPageContent />);
    await screen.findByText("My Own Deal");

    expect(screen.queryByTestId("campaigns-used")).toBeNull();
    expect(screen.queryByText(/4\/3 UGC deals used/)).toBeNull();
  });

  it("after deleting an own deal, the count is the server's re-read, not the old number", async () => {
    // The server's own-deal count drops to 2 once the DELETE has landed.
    let deleted = false;
    stubFetch(() => ({ used: deleted ? 2 : 3, limit: 3 }));
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "DELETE") deleted = true;
      return base(url, init);
    });
    render(<CampaignsPageContent />);
    const card = await screen.findByText("My Own Deal");
    expect(await screen.findByTestId("campaigns-used")).toHaveTextContent("3/3 UGC deals used");

    // The delete control sits on the hovered card's wrapper.
    let wrapper: HTMLElement | null = card;
    while (wrapper && !wrapper.className.includes("relative z-0")) wrapper = wrapper.parentElement;
    fireEvent.mouseEnter(wrapper!);
    fireEvent.click(await screen.findByRole("button", { name: "Delete UGC deal" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() =>
      expect(screen.getByTestId("campaigns-used")).toHaveTextContent("2/3 UGC deals used"),
    );
    expect(screen.queryByText("(limit reached)")).toBeNull();
    expect(screen.queryByText("My Own Deal")).toBeNull();
    // Re-read from the server: the limit endpoint was fetched again after the DELETE.
    const calls = fetchMock.mock.calls.map(([u, i]) => `${(i as RequestInit | undefined)?.method ?? "GET"} ${String(u)}`);
    const del = calls.indexOf("DELETE /api/campaigns/own-1");
    expect(del).toBeGreaterThan(-1);
    expect(calls.slice(del + 1)).toContain("GET /api/campaigns/limit");
  });
});

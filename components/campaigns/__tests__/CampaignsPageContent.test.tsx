// @vitest-environment jsdom
/**
 * CampaignsPageContent — creator campaigns page (nav restructuring: brands
 * only). Communities are reachable exclusively through the Sidebar's
 * Communities section now, so this surface must:
 *   - fetch GET /api/campaigns with `excludeCommunities=1` (the data-layer
 *     half of the fix — components/campaigns/CampaignsPageContent.tsx no
 *     longer relies on client-side hiding alone);
 *   - never render a "Communities" section/heading, even if a community-
 *     shaped campaign somehow reaches the client (presentation-layer
 *     defense-in-depth — proves the removal isn't just an artifact of the
 *     server now filtering).
 */
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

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

const communityCampaign = {
  id: "c-community",
  name: "Creator Catalyst",
  color: "#10b981",
  description: null,
  createdAt: new Date().toISOString(),
  brandId: "community-org-1",
  brand: { id: "community-org-1", brandName: "Creator Catalyst", brandLogo: null, brandColors: null, orgType: "COMMUNITY" },
  connectedAccounts: [],
  _count: { scheduledPosts: 0 },
};

const ownCampaign = {
  id: "c-own",
  name: "My Own Campaign",
  color: "#2563eb",
  description: null,
  createdAt: new Date().toISOString(),
  brandId: null,
  brand: null,
  connectedAccounts: [],
  _count: { scheduledPosts: 0 },
};

function jsonResponse(body: unknown) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
}

function stubFetch(campaigns: unknown[]) {
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    const u = String(url);
    if (u.startsWith("/api/campaigns") && u.includes("archived=1")) {
      return jsonResponse([]);
    }
    if (u.startsWith("/api/campaigns")) {
      return jsonResponse(campaigns);
    }
    if (u === "/api/posts") return jsonResponse([]);
    if (u === "/api/posts/graph-data") return jsonResponse([]);
    if (u === "/api/campaigns/limit") return jsonResponse({ limit: null });
    return jsonResponse({});
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

describe("CampaignsPageContent · brands-only (Communities removed)", () => {
  it("fetches GET /api/campaigns with excludeCommunities=1 (data-layer filter)", async () => {
    stubFetch([ownCampaign]);
    render(<CampaignsPageContent />);

    await screen.findByText("My Own Campaign");

    const calledUrls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(
      calledUrls.some((u) => u === "/api/campaigns?excludeCommunities=1"),
    ).toBe(true);
    expect(
      calledUrls.some((u) => u === "/api/campaigns?archived=1&excludeCommunities=1"),
    ).toBe(true);
  });

  it("never renders a 'Communities' section, even if a community-shaped campaign reaches the client (presentation-layer removal)", async () => {
    stubFetch([ownCampaign, communityCampaign]);
    render(<CampaignsPageContent />);

    await screen.findByText("My Own Campaign");

    expect(screen.queryByText("Communities")).toBeNull();
    // The community campaign's own name must not render as a card either —
    // the section it used to live in is gone entirely, not just relabeled.
    expect(screen.queryByText("Creator Catalyst")).toBeNull();
  });

  it("still renders the creator's own campaigns normally", async () => {
    stubFetch([ownCampaign]);
    render(<CampaignsPageContent />);

    await screen.findByText("My Own Campaign");
    // "UGC Deals" appears twice by design (the page <h1> title + the "Your
    // Campaigns" section heading, both renamed together) — both must survive
    // the Communities removal.
    expect(screen.getAllByText("UGC Deals").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("button", { name: /new deal/i })).toBeInTheDocument();
    expect(screen.getByText(/deals used/i)).toBeInTheDocument();
  });
});

describe("CampaignsPageContent · deal language (owner 2026-08-17)", () => {
  it("shows the empty state as No deals yet, not No campaigns yet", async () => {
    stubFetch([]);
    render(<CampaignsPageContent />);
    expect(await screen.findByText("No deals yet")).toBeInTheDocument();
    expect(screen.queryByText("No campaigns yet")).toBeNull();
  });

  it("opens New Deal with Join a deal and a deal search placeholder", async () => {
    stubFetch([ownCampaign]);
    fetchMock.mockImplementation((url: RequestInfo | URL) => {
      const u = String(url);
      if (u === "/api/campaigns/joinable") {
        return jsonResponse({ campaigns: [] });
      }
      if (u.startsWith("/api/campaigns") && u.includes("archived=1")) {
        return jsonResponse([]);
      }
      if (u.startsWith("/api/campaigns")) return jsonResponse([ownCampaign]);
      if (u === "/api/campaigns/limit") return jsonResponse({ limit: null });
      return jsonResponse({});
    });
    render(<CampaignsPageContent />);
    await screen.findByText("My Own Campaign");
    fireEvent.click(screen.getByRole("button", { name: /new deal/i }));
    expect(await screen.findByRole("heading", { name: "New Deal" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /join a deal/i })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /join a campaign/i })).toBeNull();
  });
});

describe("CampaignsPageContent · invite-code join refreshes the Sidebar's Communities section", () => {
  it("dispatches ripple:creator-programs-refresh on a successful connect-join (Sidebar persists across navigation, so it can't rely on a remount to see the new membership)", async () => {
    stubFetch([ownCampaign]);
    fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u === "/api/campaigns/connect") {
        return jsonResponse({ message: "Joined!" });
      }
      if (u.startsWith("/api/campaigns") && u.includes("archived=1")) return jsonResponse([]);
      if (u.startsWith("/api/campaigns")) return jsonResponse([ownCampaign]);
      if (u === "/api/posts") return jsonResponse([]);
      if (u === "/api/posts/graph-data") return jsonResponse([]);
      if (u === "/api/campaigns/limit") return jsonResponse({ limit: null });
      return jsonResponse({});
    });

    const dispatchSpy = vi.spyOn(window, "dispatchEvent");

    render(<CampaignsPageContent />);
    await screen.findByText("My Own Campaign");

    fireEvent.click(screen.getByRole("button", { name: /join brand\/community/i }));
    const codeInput = await screen.findByLabelText(/invite code/i);
    fireEvent.change(codeInput, { target: { value: "ABC123" } });
    fireEvent.click(screen.getByRole("button", { name: /^join deal$/i }));

    await waitFor(() =>
      expect(
        dispatchSpy.mock.calls.some(
          (c) => (c[0] as Event).type === "ripple:creator-programs-refresh",
        ),
      ).toBe(true),
    );
  });
});

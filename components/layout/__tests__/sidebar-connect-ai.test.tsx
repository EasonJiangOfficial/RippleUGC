// @vitest-environment jsdom
/**
 * Sidebar · "Connect Claude" bubble (spec §6.2).
 *
 * The bubble reads GET /api/user/mcp-connections (shared module cache, reset
 * per test with invalidateMcpConnections) and shows only when the server says
 * `available` and the user is not impersonating, not brand-only, not staff,
 * not collapsed, and has not dismissed it on this device.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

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
    LayoutGroup: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

const mockUseSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth/react", () => ({ useSession: () => mockUseSession() }));
vi.mock("@/lib/auth/logout", () => ({ fullLogout: vi.fn() }));
vi.mock("@/lib/theme-context", () => ({ useTheme: () => ({ theme: "dark", toggle: vi.fn() }) }));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => ({ impersonating: false, name: null, image: null }),
}));
vi.mock("@/lib/admin/use-admin-impersonation", () => ({
  useAdminImpersonationStatus: () => ({ impersonating: false, target: null, loading: false }),
}));

import { SidebarContent } from "@/components/layout/Sidebar";
import { ConnectAiCard, connectedLabel } from "@/components/layout/ConnectAiCard";
import { AI_CLIENT_LABEL, invalidateMcpConnections } from "@/components/layout/ai-connections-shared";
import type { McpConnection, McpConnectionsResponse } from "@/lib/mcp/connections-types";

const DISMISS_KEY = "ripple:connectAiDismissed";

function conn(id: string, clientKind: McpConnection["clientKind"]): McpConnection {
  return {
    id,
    clientKind,
    host: clientKind === "chatgpt" ? "chatgpt.com" : "claude.ai",
    scopes: ["ripple:read", "ripple:write"],
    createdAt: "2026-11-13T10:00:00.000Z",
    lastUsedAt: null,
  };
}

function payload(over: Partial<McpConnectionsResponse> = {}): McpConnectionsResponse {
  return {
    available: true,
    eligible: true,
    reason: null,
    impersonating: false,
    serverUrl: "https://www.rippleugc.com/api/mcp",
    connections: [],
    ...over,
  };
}

let mcp: McpConnectionsResponse = payload();
const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  invalidateMcpConnections();
  mcp = payload();
  mockUseSession.mockReturnValue({
    data: { user: { id: "creator-1", role: "CREATOR", name: "Cami", email: "cami@example.com" } },
    status: "authenticated",
  });
  fetchMock.mockImplementation((url: RequestInfo | URL) => {
    const href = String(url);
    if (href.includes("/api/user/mcp-connections")) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(mcp) });
    }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
  });
  vi.stubGlobal("fetch", fetchMock);
});

describe("Sidebar · Connect Claude bubble", () => {
  it("shows Connect Claude / or ChatGPT, links to /settings#ai, above Connect Discord", async () => {
    render(<SidebarContent />);
    const link = await screen.findByRole("link", { name: "Connect Claude or ChatGPT" });
    expect(link.getAttribute("href")).toBe("/settings#ai");
    expect(link.textContent).toContain("Connect Claude");
    expect(link.textContent).toContain("or ChatGPT");
    const discord = await screen.findByRole("link", { name: /connect your discord account/i });
    // DOCUMENT_POSITION_FOLLOWING: Discord comes after the bubble.
    expect(link.compareDocumentPosition(discord) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("fetches the connections once even with two readers mounted", async () => {
    render(
      <>
        <ConnectAiCard />
        <ConnectAiCard />
      </>,
    );
    await screen.findAllByRole("link", { name: "Connect Claude or ChatGPT" });
    const calls = fetchMock.mock.calls.filter(([u]) => String(u).includes("/api/user/mcp-connections"));
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["available:false", { available: false }],
    ["impersonating", { impersonating: true }],
    ["brand-only", { eligible: false, reason: "brand_only" as const }],
    ["staff", { eligible: false, reason: "staff" as const }],
  ])("is hidden when %s", async (_name, over) => {
    mcp = payload(over);
    render(<ConnectAiCard />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole("link", { name: "Connect Claude or ChatGPT" })).toBeNull();
  });

  it("is hidden when the GET fails", async () => {
    fetchMock.mockImplementation(() => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }));
    render(<ConnectAiCard />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId("connect-ai-card")).toBeNull();
  });

  it("shows for a lapsed plan (not eligible, reason plan)", async () => {
    mcp = payload({ eligible: false, reason: "plan" });
    render(<ConnectAiCard />);
    expect(await screen.findByRole("link", { name: "Connect Claude or ChatGPT" })).toBeTruthy();
  });

  it("renders nothing while loading", () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const { container } = render(<ConnectAiCard />);
    expect(container.innerHTML).toBe("");
  });

  it("is hidden in the collapsed rail", async () => {
    render(<SidebarContent collapsed />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId("connect-ai-card")).toBeNull();
  });

  it("dismisses with the X, persists the key, and stays hidden on the next mount", async () => {
    const first = render(<ConnectAiCard />);
    await screen.findByTestId("connect-ai-card");
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByTestId("connect-ai-card")).toBeNull();
    expect(window.localStorage.getItem(DISMISS_KEY)).not.toBeNull();
    first.unmount();

    render(<ConnectAiCard />);
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByTestId("connect-ai-card")).toBeNull();
  });

  it("still renders when localStorage throws", async () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(<ConnectAiCard />);
    expect(await screen.findByTestId("connect-ai-card")).toBeTruthy();
    spy.mockRestore();
  });

  it("shows the connected label with the success dot", async () => {
    mcp = payload({ connections: [conn("c1", "chatgpt")] });
    render(<ConnectAiCard />);
    const link = await screen.findByRole("link", { name: "Connect Claude or ChatGPT" });
    expect(link.textContent).toBe("ChatGPTconnected");
    expect(link.querySelector("[title]")?.getAttribute("title")).toBe("ChatGPT connected");
    expect(link.querySelector(".bg-\\[var\\(--color-success\\)\\]")).not.toBeNull();
  });

  it("updates its label after the cache is invalidated (a revoke)", async () => {
    mcp = payload({ connections: [conn("c1", "claude")] });
    render(<ConnectAiCard />);
    await screen.findByTitle("Claude connected");
    mcp = payload({ connections: [] });
    invalidateMcpConnections();
    expect(await screen.findByText("Connect Claude")).toBeTruthy();
  });
});

describe("connectedLabel", () => {
  it("names one app, counts claude-code as Claude, and counts two apps", () => {
    expect(connectedLabel([])).toBeNull();
    expect(connectedLabel([conn("a", "claude")])).toBe("Claude connected");
    expect(connectedLabel([conn("a", "claude-code")])).toBe("Claude connected");
    expect(connectedLabel([conn("a", "claude"), conn("b", "claude-code")])).toBe("Claude connected");
    expect(connectedLabel([conn("a", "chatgpt")])).toBe("ChatGPT connected");
    expect(connectedLabel([conn("a", "claude-code"), conn("b", "chatgpt")])).toBe("2 AI apps connected");
    expect(connectedLabel([conn("a", "grok")])).toBe("Grok connected");
    expect(connectedLabel([conn("a", "grok"), conn("b", "chatgpt"), conn("c", "claude")])).toBe("3 AI apps connected");
    expect(connectedLabel([conn("a", "cursor")])).toBe("Cursor connected");
    expect(AI_CLIENT_LABEL.grok).toBe("Grok");
  });
});

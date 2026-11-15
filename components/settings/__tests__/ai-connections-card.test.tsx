// @vitest-environment jsdom
/**
 * Settings · AI connections card (spec §6.4): every state in the spec table,
 * the two-step revoke (focus to Keep, cache cleared), and the copy toast.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toast }));

import { AiConnectionsCard, AI_SETUP_STEPS } from "@/components/settings/AiConnectionsCard";
import { ConnectAiCard } from "@/components/layout/ConnectAiCard";
import { invalidateMcpConnections } from "@/components/layout/ai-connections-shared";
import type { McpConnection, McpConnectionsResponse } from "@/lib/mcp/connections-types";

const SERVER_URL = "https://www.rippleugc.com/api/mcp";

function conn(id: string, clientKind: McpConnection["clientKind"], scopes = ["ripple:read", "ripple:write"]): McpConnection {
  return {
    id,
    clientKind,
    host: clientKind === "chatgpt" ? "chatgpt.com" : "claude.ai",
    scopes,
    createdAt: "2026-11-13T10:00:00.000Z",
    lastUsedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
  };
}

function payload(over: Partial<McpConnectionsResponse> = {}): McpConnectionsResponse {
  return {
    available: true,
    eligible: true,
    reason: null,
    impersonating: false,
    serverUrl: SERVER_URL,
    connections: [],
    ...over,
  };
}

let mcp: McpConnectionsResponse = payload();
let getStatus = 200;
let deleteStatus = 204;
const fetchMock = vi.fn();
const mcpGets = () =>
  fetchMock.mock.calls.filter(([u, init]) => String(u) === "/api/user/mcp-connections" && !init?.method).length;

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  invalidateMcpConnections();
  mcp = payload();
  getStatus = 200;
  deleteStatus = 204;
  fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "DELETE") {
      return Promise.resolve({ ok: deleteStatus < 300, status: deleteStatus, json: () => Promise.resolve({}) });
    }
    return Promise.resolve({ ok: getStatus < 300, status: getStatus, json: () => Promise.resolve(mcp) });
  });
  vi.stubGlobal("fetch", fetchMock);
});

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("AiConnectionsCard", () => {
  it("renders nothing while loading (no skeleton flash for users the connector is off for)", () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const { container } = render(<AiConnectionsCard />);
    expect(container.innerHTML).toBe("");
  });

  it.each([
    ["available:false", { available: false }],
    ["impersonating", { impersonating: true }],
  ])("is not rendered when %s", async (_n, over) => {
    mcp = payload(over);
    const { container } = render(<AiConnectionsCard />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await settle();
    expect(container.innerHTML).toBe("");
  });

  it("empty: server URL, setup and the empty line", async () => {
    render(<AiConnectionsCard />);
    expect(await screen.findByText("No AI apps connected yet.")).toBeTruthy();
    expect((screen.getByLabelText("Server URL") as HTMLInputElement).value).toBe(SERVER_URL);
    expect(screen.getByText("Use this exact URL, with www.")).toBeTruthy();
    expect(screen.getByText("AI connections")).toBeTruthy();
  });

  it("setup switches between the Claude and ChatGPT steps", async () => {
    render(<AiConnectionsCard />);
    await screen.findByTestId("ai-setup");
    expect(screen.getByText(AI_SETUP_STEPS.claude[0])).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "ChatGPT" }));
    expect(screen.getByText(AI_SETUP_STEPS.chatgpt[0])).toBeTruthy();
    expect(screen.queryByText(AI_SETUP_STEPS.claude[0])).toBeNull();
  });

  it("setup has a Grok tab with the grok.com connector steps", async () => {
    render(<AiConnectionsCard />);
    await screen.findByTestId("ai-setup");
    fireEvent.click(screen.getByRole("tab", { name: "Grok" }));
    const steps = screen.getByTestId("ai-setup-steps-grok");
    expect(steps.textContent).toContain("grok.com/connectors");
    expect(steps.textContent).toContain("New Connector");
    expect(steps.textContent).toContain("Custom");
    expect(screen.queryByText(/paid Claude or ChatGPT plan/)).toBeNull();
    expect(screen.queryByText(AI_SETUP_STEPS.claude[0])).toBeNull();
  });

  it("Copy writes the URL and toasts Copied", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<AiConnectionsCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Copy" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Copied"));
    expect(writeText).toHaveBeenCalledWith(SERVER_URL);
  });

  it("connected rows: label, host, Read / Read & write badge and meta", async () => {
    mcp = payload({ connections: [conn("c1", "claude"), conn("c2", "chatgpt", ["ripple:read"])] });
    render(<AiConnectionsCard />);
    const rows = await screen.findAllByTestId("ai-connection-row");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("Claude")).toBeTruthy();
    expect(within(rows[0]).getByText("claude.ai")).toBeTruthy();
    expect(within(rows[0]).getByText("Read & write")).toBeTruthy();
    expect(rows[0].textContent).toMatch(/Connected Nov 13 · Used 2 minutes ago/);
    expect(within(rows[1]).getByText("ChatGPT")).toBeTruthy();
    expect(within(rows[1]).getByText("Read")).toBeTruthy();
  });

  it.each([
    ["grok", "Grok", "grok.com"],
    ["cursor", "Cursor", "www.cursor.com"],
  ] as const)("labels a %s connection with its app and callback host", async (kind, label, host) => {
    mcp = payload({ connections: [{ ...conn("c3", kind), host }] });
    render(<AiConnectionsCard />);
    const [row] = await screen.findAllByTestId("ai-connection-row");
    expect(within(row).getByText(label)).toBeTruthy();
    expect(within(row).getByText(host)).toBeTruthy();
  });

  it("revoke: two-step confirm, focus on Keep, Keep cancels", async () => {
    mcp = payload({ connections: [conn("c1", "claude")] });
    render(<AiConnectionsCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Revoke Claude" }));
    const confirm = screen.getByTestId("ai-revoke-confirm");
    expect(confirm.textContent).toContain("Claude stops working until you connect again.");
    const keep = within(confirm).getByRole("button", { name: "Keep" });
    expect(document.activeElement).toBe(keep);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    fireEvent.click(keep);
    expect(screen.queryByTestId("ai-revoke-confirm")).toBeNull();
  });

  it("revoke: DELETEs, removes the row, toasts, and clears the shared cache (the bubble refetches)", async () => {
    mcp = payload({ connections: [conn("c1", "claude"), conn("c2", "chatgpt")] });
    render(
      <>
        <ConnectAiCard />
        <AiConnectionsCard />
      </>,
    );
    await screen.findByTitle("2 AI apps connected");
    expect(mcpGets()).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Revoke Claude" }));
    mcp = payload({ connections: [conn("c2", "chatgpt")] });
    fireEvent.click(within(screen.getByTestId("ai-revoke-confirm")).getByRole("button", { name: "Revoke" }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Disconnected."));
    const del = fetchMock.mock.calls.find(([, init]) => init?.method === "DELETE");
    expect(String(del?.[0])).toBe("/api/user/mcp-connections/c1");
    expect(screen.getAllByTestId("ai-connection-row")).toHaveLength(1);
    expect(await screen.findByTitle("ChatGPT connected")).toBeTruthy();
    expect(mcpGets()).toBe(2);
  });

  it("revoke error: inline danger text and the row stays", async () => {
    mcp = payload({ connections: [conn("c1", "claude")] });
    deleteStatus = 500;
    render(<AiConnectionsCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Revoke Claude" }));
    fireEvent.click(within(screen.getByTestId("ai-revoke-confirm")).getByRole("button", { name: "Revoke" }));
    expect(await screen.findByText("Couldn't revoke. Try again.")).toBeTruthy();
    expect(screen.getAllByTestId("ai-connection-row")).toHaveLength(1);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("not eligible (plan): See plans, no setup, existing rows keep Revoke", async () => {
    mcp = payload({ eligible: false, reason: "plan", connections: [conn("c1", "claude")] });
    render(<AiConnectionsCard />);
    expect(await screen.findByText("AI connections need an active plan.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "See plans" }).getAttribute("href")).toBe("/pricing/decide");
    expect(screen.queryByTestId("ai-setup")).toBeNull();
    expect(screen.queryByTestId("ai-server-url")).toBeNull();
    expect(screen.getByRole("button", { name: "Revoke Claude" })).toBeTruthy();
  });

  it("brand-only: the not-available line, no setup", async () => {
    mcp = payload({ eligible: false, reason: "brand_only" });
    render(<AiConnectionsCard />);
    expect(await screen.findByText("Not available for brand accounts yet.")).toBeTruthy();
    expect(screen.queryByTestId("ai-setup")).toBeNull();
  });

  it("load error: message + Retry, and Retry refetches", async () => {
    getStatus = 500;
    render(<AiConnectionsCard />);
    expect(await screen.findByText("Couldn't load AI connections.")).toBeTruthy();
    getStatus = 200;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No AI apps connected yet.")).toBeTruthy();
    await settle();
    expect(mcpGets()).toBe(2);
  });
});

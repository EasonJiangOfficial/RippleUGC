/**
 * /connect/ai consent page: server-side facts → ConsentCard props
 * (docs/plans/mcp-connector-spec.md §6.3, SR-11/SR-13, review fix F6).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const m = vi.hoisted(() => ({
  session: vi.fn(),
  read: vi.fn(),
  refusal: vi.fn(),
  bound: vi.fn(),
  coach: vi.fn(),
  cookie: undefined as string | undefined,
}));
vi.mock("next-auth", () => ({ getServerSession: m.session }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/mcp/lenses", () => ({ hasCommunityLens: m.coach }));
vi.mock("@/lib/mcp/authorize", () => ({
  MCP_AUTH_REQUEST_COOKIE: "mcp_ar",
  authRequestBoundTo: m.bound,
  readAuthRequest: m.read,
  refusalFor: m.refusal,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "mcp_ar" && m.cookie ? { name, value: m.cookie } : undefined),
    getAll: () => (m.cookie ? [{ name: "mcp_ar", value: m.cookie }] : []),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { url }); },
  notFound: () => { throw new Error("NEXT_NOT_FOUND"); },
}));
vi.mock("@/components/oauth/ConsentCard", () => ({ ConsentCard: () => null }));

import ConnectAiPage from "../page";

const RID = "Zm9vYmFyX2Jhei1xdXV4LXJp";
const rid22 = RID.slice(0, 22);
const PENDING = {
  clientId: "https://claude.ai/oauth/claude-code-client-metadata",
  clientKind: "claude",
  redirectUri: "https://claude.ai/api/mcp/auth_callback",
  codeChallenge: "x".repeat(43),
  scopes: ["ripple:read", "ripple:write"],
  resource: "https://www.rippleugc.com/api/mcp",
  state: "s",
};

async function render(req: string | undefined = rid22) {
  const el = (await ConnectAiPage({ searchParams: Promise.resolve({ req }) })) as ReactElement<{ children: ReactElement<Record<string, unknown>> }>;
  return el.props.children.props;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("MCP_ISSUER", "https://www.rippleugc.com");
  m.cookie = rid22;
  m.session.mockResolvedValue({ user: { id: "u1", name: "Maya", email: "maya@example.invalid" } });
  m.read.mockResolvedValue(PENDING);
  m.bound.mockImplementation((value: string | undefined, rid: string) => value === rid);
  m.refusal.mockResolvedValue(null);
  m.coach.mockResolvedValue(false);
});

describe("/connect/ai", () => {
  it("MCP_ISSUER unset → 404", async () => {
    vi.stubEnv("MCP_ISSUER", "");
    await expect(render()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("signed out → /login with the request id kept (SR-11)", async () => {
    m.session.mockResolvedValue(null);
    const err = await render().catch((e) => e);
    expect(err.url).toMatch(/^\/login\?callbackUrl=%2Fconnect%2Fai%3Freq%3D[A-Za-z0-9_-]+$/);
    expect(err.url).toContain(rid22);
  });

  it("a valid, browser-bound request → the card with Ripple scopes stripped and the host chip", async () => {
    const props = await render();
    expect(props).toMatchObject({ clientKind: "claude", host: "claude.ai", scopes: ["read", "write"], userName: "Maya", userEmail: "maya@example.invalid", rid: rid22, refusal: null, isCommunityLeader: false });
  });

  it("a loopback redirect shows localhost", async () => {
    m.read.mockResolvedValue({ ...PENDING, clientKind: "claude-code", redirectUri: "http://127.0.0.1:53682/callback" });
    expect((await render()).host).toBe("localhost");
  });

  it.each([
    ["an unknown rid", () => m.read.mockResolvedValue(null)],
    ["no mcp_ar cookie (link sent to someone else, F6)", () => { m.cookie = undefined; }],
    ["a cookie for another rid", () => { m.cookie = "A".repeat(22); }],
  ])("%s → expired, and refusals are not consulted", async (_label, arrange) => {
    arrange();
    const props = await render();
    expect(props.refusal).toBe("expired");
    expect(m.refusal).not.toHaveBeenCalled();
  });

  it("a malformed rid → expired without a Redis read", async () => {
    expect((await render("../../etc")).refusal).toBe("expired");
    expect(m.read).not.toHaveBeenCalled();
  });

  it.each([
    ["unavailable", "mode_off"],
    ["impersonating", "impersonating"],
    ["staff", "staff"],
    ["brand_only", "brand_only"],
    ["needs_plan", "plan"],
  ])("server refusal %s → card refusal %s (SR-13)", async (server, card) => {
    m.refusal.mockResolvedValue(server);
    expect((await render()).refusal).toBe(card);
  });

  it("a community leader gets the students line", async () => {
    m.coach.mockResolvedValue(true);
    expect((await render()).isCommunityLeader).toBe(true);
  });
});

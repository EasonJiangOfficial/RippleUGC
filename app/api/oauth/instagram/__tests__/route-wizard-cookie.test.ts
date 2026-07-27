/**
 * GET /api/oauth/instagram — wizard_return cookie hygiene (NEW-4).
 *
 * A prior account-level wizard connect leaves a 15-min wizard_return cookie. An
 * ordinary start that carries NO returnUrl must EXPIRE that stale cookie so it
 * can't later redirect a normal connect into an old join wizard; a start WITH a
 * valid returnUrl must SET it. Real handler (mocked provider/session/prisma).
 *
 * The sibling route.test.ts covers the pure URL/state logic; this file drives
 * the real handler for the cookie behavior that pure test can't reach.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockCampaignFindFirst = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: { campaign: { findFirst: (...a: unknown[]) => mockCampaignFindFirst(...a) } },
}));

const mockResolveProvider = vi.fn();
const mockGetProvider = vi.fn();
vi.mock("@/lib/providers/registry", () => ({
  resolveProviderForNewConnection: (...a: unknown[]) => mockResolveProvider(...a),
  getProvider: (...a: unknown[]) => mockGetProvider(...a),
}));

const mockSetPendingAttach = vi.fn();
vi.mock("@/lib/oauth-pfm-pending-attach", () => ({
  setPfmPendingAttach: (...a: unknown[]) => mockSetPendingAttach(...a),
}));

vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");

import { GET } from "@/app/api/oauth/instagram/route";

function makeReq(
  params: Record<string, string>,
  cookies?: Record<string, string>,
): NextRequest {
  const url = new URL("https://app.example.com/api/oauth/instagram");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const req = new NextRequest(url.toString());
  if (cookies) for (const [k, v] of Object.entries(cookies)) req.cookies.set(k, v);
  return req;
}

const WIZARD_PATH = "/campaigns/join?master=abc";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({
    session: { user: { id: "u1", email: "u1@x.com", adminRole: "REVIEWER" } },
    userId: "u1",
    error: null,
  });
  mockGetProvider.mockResolvedValue({
    buildAuthRedirectUrl: vi.fn().mockResolvedValue("https://provider.example/auth"),
  });
  mockCampaignFindFirst.mockResolvedValue(null);
});

describe("GET /api/oauth/instagram — wizard_return cookie hygiene (NEW-4)", () => {
  it("DIRECT ordinary start with NO returnUrl EXPIRES a stale wizard_return cookie", async () => {
    mockResolveProvider.mockReturnValue("META_DIRECT");
    const res = await GET(makeReq({}, { wizard_return: WIZARD_PATH }));
    // Cookie present on the response but cleared (empty value).
    const c = res.cookies.get("wizard_return");
    expect(c?.value).toBe("");
  });

  it("DIRECT start WITH a valid returnUrl SETS wizard_return", async () => {
    mockResolveProvider.mockReturnValue("META_DIRECT");
    const res = await GET(makeReq({ returnUrl: WIZARD_PATH }));
    expect(res.cookies.get("wizard_return")?.value).toBe(WIZARD_PATH);
  });

  it("PFM ordinary start EXPIRES a stale wizard_return cookie (PFM uses pfm_return)", async () => {
    mockResolveProvider.mockReturnValue("POST_FOR_ME");
    // pfm_confirm_account=1 skips the account-choice interstitial.
    const res = await GET(
      makeReq({ pfm_confirm_account: "1" }, { wizard_return: WIZARD_PATH }),
    );
    expect(res.cookies.get("wizard_return")?.value).toBe("");
  });

  it("DIRECT campaign connect (has campaignId) EXPIRES a stale wizard_return cookie", async () => {
    mockResolveProvider.mockReturnValue("META_DIRECT");
    mockCampaignFindFirst.mockResolvedValue({ id: "camp-1" });
    const res = await GET(
      makeReq({ campaignId: "camp-1" }, { wizard_return: WIZARD_PATH }),
    );
    expect(res.cookies.get("wizard_return")?.value).toBe("");
  });
});

/**
 * GET /api/oauth/youtube — wizard_return cookie hygiene (NEW-4).
 *
 * An ordinary start with NO returnUrl must EXPIRE any stale wizard_return
 * cookie (both the PFM branch and the reviewer direct-Google branch); a start
 * WITH a valid returnUrl must SET it. Real handler (mocked deps).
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

const mockStoreNonce = vi.fn();
vi.mock("@/lib/oauth-state", () => ({
  storeOAuthNonce: (...a: unknown[]) => mockStoreNonce(...a),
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
vi.stubEnv("GOOGLE_CLIENT_ID", "test-client");

import { GET } from "@/app/api/oauth/youtube/route";

function makeReq(
  params: Record<string, string>,
  cookies?: Record<string, string>,
): NextRequest {
  const url = new URL("https://app.example.com/api/oauth/youtube");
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
  mockStoreNonce.mockResolvedValue(undefined);
  mockCampaignFindFirst.mockResolvedValue(null);
});

describe("GET /api/oauth/youtube — wizard_return cookie hygiene (NEW-4)", () => {
  it("DIRECT (Google) ordinary start with NO returnUrl EXPIRES a stale wizard_return cookie", async () => {
    mockResolveProvider.mockReturnValue("YOUTUBE_DIRECT");
    const res = await GET(makeReq({}, { wizard_return: WIZARD_PATH }));
    expect(res.cookies.get("wizard_return")?.value).toBe("");
  });

  it("DIRECT (Google) start WITH a valid returnUrl SETS wizard_return", async () => {
    mockResolveProvider.mockReturnValue("YOUTUBE_DIRECT");
    const res = await GET(makeReq({ returnUrl: WIZARD_PATH }));
    expect(res.cookies.get("wizard_return")?.value).toBe(WIZARD_PATH);
  });

  it("PFM ordinary start EXPIRES a stale wizard_return cookie", async () => {
    mockResolveProvider.mockReturnValue("POST_FOR_ME");
    const res = await GET(
      makeReq({ pfm_confirm_account: "1" }, { wizard_return: WIZARD_PATH }),
    );
    expect(res.cookies.get("wizard_return")?.value).toBe("");
  });
});

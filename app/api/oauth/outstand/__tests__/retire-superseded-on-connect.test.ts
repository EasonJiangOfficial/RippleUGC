/**
 * The Outstand callback must retire the row this reconnect superseded — and
 * must never let that clean-up cost the creator their reconnect.
 *
 * Why the callback is where this belongs (2026-08-20 production defect): the
 * upsert key is `@@unique([userId, platform, platformUserId])`, and
 * `platformUserId` is provider-scoped. Post for Me and Outstand hand back
 * different ids for the same social account, so the upsert can only ever
 * INSERT a second live row. Nothing downstream of the callback knows a
 * reconnect just happened, so nothing downstream can pair the two rows.
 *
 * Real handler, mocked deps — mirrors outstand-connect.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockCampaignFindFirst = vi.fn();
const mockAccountUpsert = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findFirst: (...a: unknown[]) => mockCampaignFindFirst(...a) },
    connectedAccount: { upsert: (...a: unknown[]) => mockAccountUpsert(...a) },
  },
}));

vi.mock("@/lib/encrypt", () => ({ encrypt: (v: string) => `enc(${v})` }));

const mockRetire = vi.fn();
vi.mock("@/lib/accounts/retire-superseded", () => ({
  retireSupersededAccounts: (...a: unknown[]) => mockRetire(...a),
}));

const syncPostsMock = vi.fn().mockResolvedValue({ synced: 0, errors: 0 });
vi.mock("@/lib/providers/outstand", () => ({
  syncOutstandPosts: (...a: unknown[]) => syncPostsMock(...a),
}));

// The connect-time full-history sync runs in `after()`; this file is about the
// redirect and the row, so the deferred work is dropped.
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: () => {} };
});

vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
vi.stubEnv("NEXTAUTH_SECRET", "test-secret-for-state-signing");
vi.stubEnv("OUTSTAND_API_KEY", "ost_test");
vi.stubEnv("OUTSTAND_ORG_ID", "org_test");

import { GET as callbackGET } from "@/app/api/oauth/outstand/callback/route";
import {
  OUTSTAND_STATE_COOKIE,
  createOutstandState,
} from "@/lib/oauth-outstand";

const USER = "user_owner";
const OTHER_USER = "user_attacker";

/** The row the upsert returns — the survivor the retire pass must be given. */
const SAVED = {
  id: "ca_new",
  userId: USER,
  platform: "INSTAGRAM",
  username: "ftc.develops",
  provider: "OUTSTAND",
  platformUserId: "28233288879639",
  campaignId: null,
};

const SUCCESS_QUERY =
  "?success=true&account_id=acc_123&network_unique_id=28233288879639" +
  "&username=ftc.develops";

function callbackReq(query: string, stateCookie?: string): NextRequest {
  const req = new NextRequest(
    `https://app.example.com/api/oauth/outstand/callback${query}`,
  );
  if (stateCookie) req.cookies.set(OUTSTAND_STATE_COOKIE, stateCookie);
  return req;
}

function goodState(userId = USER) {
  return createOutstandState({ userId, network: "instagram", campaignId: null });
}

/** Where the handler sent the creator — 302 header or popup-bridge HTML. */
async function destinationOf(res: Response): Promise<string> {
  return res.headers.get("location") ?? (await res.text());
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: USER, error: null });
  mockCampaignFindFirst.mockResolvedValue(null);
  mockAccountUpsert.mockResolvedValue(SAVED);
  mockRetire.mockResolvedValue({
    retiredAccountIds: ["ca_old"],
    repointedTargetIds: ["t_1"],
    duplicateTargetIds: [],
    adoptedCampaignId: null,
  });
});

describe("outstand callback retires the superseded row", () => {
  it("hands the SAVED row to the retire pass, after the upsert", async () => {
    const res = await callbackGET(callbackReq(SUCCESS_QUERY, goodState()));

    expect(mockAccountUpsert).toHaveBeenCalledTimes(1);
    expect(mockRetire).toHaveBeenCalledTimes(1);
    // The survivor must be the row the upsert just wrote — matching needs its
    // id (to exclude itself), its provider (the safety rail) and its handle.
    expect(mockRetire).toHaveBeenCalledWith(SAVED);
    expect(await destinationOf(res)).toContain("success=instagram");
  });

  it("still completes the connect when the retire pass throws", async () => {
    // Best-effort by contract: a failure here leaves the creator with the
    // duplicate they already had, never with a failed reconnect.
    mockRetire.mockRejectedValue(new Error("deadlock detected"));

    const res = await callbackGET(callbackReq(SUCCESS_QUERY, goodState()));

    const dest = await destinationOf(res);
    expect(dest).toContain("success=instagram");
    expect(dest).not.toContain("error=");
  });

  it("retires nothing when the state was minted for another creator", async () => {
    // A forged/cross-user state must not reach a write at all — retiring on
    // one would let an attacker disconnect a stranger's live account.
    const res = await callbackGET(callbackReq(SUCCESS_QUERY, goodState(OTHER_USER)));

    expect(mockAccountUpsert).not.toHaveBeenCalled();
    expect(mockRetire).not.toHaveBeenCalled();
    expect(await destinationOf(res)).toContain("outstand_state_invalid");
  });

  it("retires nothing when the provider reported a failed connect", async () => {
    const res = await callbackGET(
      callbackReq("?success=false&error=access_denied", goodState()),
    );

    expect(mockAccountUpsert).not.toHaveBeenCalled();
    expect(mockRetire).not.toHaveBeenCalled();
    expect(await destinationOf(res)).toContain("outstand_failed");
  });

  it("retires nothing when the callback carried no account identity", async () => {
    // `username || platformUserId` would otherwise fall through with a blank
    // handle, and a blank handle must never be matched against anything.
    const res = await callbackGET(
      callbackReq("?success=true&username=ftc.develops", goodState()),
    );

    expect(mockAccountUpsert).not.toHaveBeenCalled();
    expect(mockRetire).not.toHaveBeenCalled();
  });
});

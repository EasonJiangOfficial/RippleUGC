/**
 * The Outstand callback must queue the 30-day back-catalogue import — and must
 * never let that queue attempt cost the creator their reconnect.
 *
 * Why this test exists: `requestOutstandHistoryImport` shipped in #1382 as a
 * standalone module with its own tests, but NOTHING CALLED IT. The callback was
 * owned by another agent at the time, so the wiring was a hand-off. A module
 * that is correct and unreachable is the same as a module that does not exist,
 * and nothing else in the suite would have noticed.
 *
 * Why it matters more than it looks: Post for Me was back-filling each
 * creator's whole catalogue. On production, 17,970 of its 24,737 PlatformPost
 * rows are posts Ripple never published — about 73%. Without this call a
 * reconnected creator's analytics collapse to only what Ripple posts after the
 * cutover, and 263 live campaigns price on views.
 *
 * Real handler, mocked deps — mirrors retire-superseded-on-connect.test.ts.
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

const mockRequestImport = vi.fn();
vi.mock("@/lib/providers/outstand-import", () => ({
  requestOutstandHistoryImport: (...a: unknown[]) => mockRequestImport(...a),
}));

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

/** The row the upsert returns — the account whose history must be imported. */
const SAVED = {
  id: "ca_new",
  userId: USER,
  platform: "INSTAGRAM",
  username: "ftc.develops",
  provider: "OUTSTAND",
  providerAccountId: "acc_123",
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
    retiredAccountIds: [],
    repointedTargetIds: [],
    duplicateTargetIds: [],
    adoptedCampaignId: null,
  });
  mockRequestImport.mockResolvedValue({ queued: true });
});

describe("outstand callback queues the back-catalogue import", () => {
  it("asks for the history import with the row the upsert just wrote", async () => {
    const res = await callbackGET(callbackReq(SUCCESS_QUERY, goodState()));

    expect(mockAccountUpsert).toHaveBeenCalledTimes(1);
    // Removing the `await requestOutstandHistoryImport(saved)` call
    // turns this red. That is the whole point: the module had tests, the wiring
    // had none.
    expect(mockRequestImport).toHaveBeenCalledTimes(1);
    // It must be the SAVED row: the import keys on `providerAccountId`, which
    // only exists on the persisted account, not on the query params.
    expect(mockRequestImport).toHaveBeenCalledWith(SAVED);
    expect(await destinationOf(res)).toContain("success=instagram");
  });

  it("still completes the connect when queuing the import throws", async () => {
    // Best-effort by contract. A creator who reconnected IS connected; losing
    // the back-catalogue is recoverable (the backfill script re-queues it),
    // whereas a failed reconnect strands them on a dead provider.
    mockRequestImport.mockRejectedValue(new Error("outstand 500"));

    const res = await callbackGET(callbackReq(SUCCESS_QUERY, goodState()));

    // Read the body ONCE — a Response body is single-use, and reading it twice
    // throws "Body is unusable", which looks like a handler failure and is not.
    const dest = await destinationOf(res);
    expect(dest).toContain("success=instagram");
    expect(dest).not.toContain("error=");
  });

  it("does not queue an import when the connect itself failed", async () => {
    // No account was written, so there is nothing to import history for.
    const res = await callbackGET(
      callbackReq("?error=access_denied", goodState()),
    );

    expect(mockAccountUpsert).not.toHaveBeenCalled();
    expect(mockRequestImport).not.toHaveBeenCalled();
    expect(await destinationOf(res)).toContain("error=");
  });

  it("does not queue an import when the state is invalid", async () => {
    // A forged or replayed callback must not trigger an outbound crawl.
    const res = await callbackGET(callbackReq(SUCCESS_QUERY));

    expect(mockRequestImport).not.toHaveBeenCalled();
    expect(await destinationOf(res)).toContain("error=");
  });
});

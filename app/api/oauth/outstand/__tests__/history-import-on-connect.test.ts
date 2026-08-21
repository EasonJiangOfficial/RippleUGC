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

const mockSyncPosts = vi.fn();
vi.mock("@/lib/providers/outstand", () => ({
  syncOutstandPosts: (...a: unknown[]) => mockSyncPosts(...a),
}));

// `after()` runs the callback post-response. Here it runs INLINE and is
// awaited, which is the only way a test can observe work the platform would
// otherwise do after the redirect is already on the wire.
const afterTasks: (() => unknown)[] = [];
/** Set to make the next `after()` CALL itself throw, as the real one does
 *  when there is no request scope to attach the work to. */
let afterThrows: Error | null = null;
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    // Stored, NOT started. `after()` work must not have run by the time the
    // response is returned — that is the property under test.
    after: (fn: () => unknown) => {
      if (afterThrows) throw afterThrows;
      afterTasks.push(fn);
    },
  };
});

/** Drain everything `after()` queued during the request. */
async function flushAfter(): Promise<void> {
  await Promise.all(afterTasks.splice(0).map((fn) => fn()));
}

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
  mockSyncPosts.mockResolvedValue({ synced: 3, errors: 0 });
  afterTasks.length = 0;
  afterThrows = null;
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

// ─── The posts have to actually ARRIVE ───────────────────────────────────────

/**
 * Queueing an import is not ingest.
 *
 * Production, 2026-08-20: account i5zVB's import job RP8Hd completed with
 * `imported: 191` and `GET /posts?social_account_id=i5zVB` returned all 191 —
 * while Ripple held ZERO PlatformPost rows for it. Nothing on the connect path
 * ever called the sync, so the creator's accounts page read "0 posts" and the
 * only thing that would ever fix it was the hourly refresh cron, which rotates
 * a fleet-sized budget and reaches a brand-new account whenever it gets round
 * to it.
 */
describe("outstand callback — connect-time sync", () => {
  it("syncs the account's FULL back catalogue without waiting for the cron", async () => {
    const res = await callbackGET(callbackReq(SUCCESS_QUERY, goodState()));
    await flushAfter();

    // `recentDays: null` = unbounded. This is the whole history arriving on
    // connect, NOT the 14-day recurring refresh.
    expect(mockSyncPosts).toHaveBeenCalledWith(SAVED, { recentDays: null });
    expect(await destinationOf(res)).toContain("success=instagram");
  });

  it("returns the redirect WITHOUT waiting for the sync", async () => {
    // A 191-post catalogue at ~1.2s per analytics call is roughly four
    // minutes. Awaited inline, the creator stares at a hanging OAuth redirect
    // for it; returned as a bare unawaited promise, the platform kills the
    // work the moment the redirect is sent and the sync is truncated
    // mid-loop — the exact failure already documented on the YouTube callback.
    // `after()` is the only shape that is both fast and complete, so the
    // response must be decided with the sync still unstarted.
    const res = await callbackGET(callbackReq(SUCCESS_QUERY, goodState()));

    expect(await destinationOf(res)).toContain("success=instagram");
    expect(mockSyncPosts).not.toHaveBeenCalled();

    await flushAfter();
    expect(mockSyncPosts).toHaveBeenCalledTimes(1);
  });

  it("syncs AFTER queueing the import, never instead of it", async () => {
    await callbackGET(callbackReq(SUCCESS_QUERY, goodState()));
    await flushAfter();

    // Both run. The queue starts the crawl for history Outstand does not hold
    // yet; the sync collects everything it ALREADY holds — which on a reconnect
    // is the entire catalogue, available immediately.
    expect(mockRequestImport).toHaveBeenCalledTimes(1);
    expect(mockSyncPosts).toHaveBeenCalledTimes(1);
    expect(mockRequestImport.mock.invocationCallOrder[0]).toBeLessThan(
      mockSyncPosts.mock.invocationCallOrder[0],
    );
  });

  it("a failed sync never costs the creator their connect", async () => {
    mockSyncPosts.mockRejectedValue(new Error("outstand 500"));

    const res = await callbackGET(callbackReq(SUCCESS_QUERY, goodState()));
    const dest = await destinationOf(res);
    await expect(flushAfter()).resolves.not.toThrow();

    expect(dest).toContain("success=instagram");
    expect(dest).not.toContain("error=");
  });

  it("a connect survives after() itself refusing to schedule the sync", async () => {
    // `after()` does not just reject later — it THROWS on the spot when there
    // is no request scope, and this call sits before the response is built.
    // Unguarded, a deferred convenience turns a saved account into the "we
    // could not save that account" error page.
    afterThrows = new Error("`after` was called outside a request scope.");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await callbackGET(callbackReq(SUCCESS_QUERY, goodState()));
    const dest = await destinationOf(res);

    expect(dest).toContain("success=instagram");
    expect(dest).not.toContain("error=");
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("could not SCHEDULE the connect-time sync"),
      expect.anything(),
    );
    errorSpy.mockRestore();
  });

  it("does not sync when the connect itself failed", async () => {
    await callbackGET(callbackReq("?error=access_denied", goodState()));
    await flushAfter();

    expect(mockSyncPosts).not.toHaveBeenCalled();
  });
});

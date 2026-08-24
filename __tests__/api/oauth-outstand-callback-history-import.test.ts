/**
 * GET /api/oauth/outstand/callback — the WIRING of the 30-day history import.
 *
 * The feature shipped once with `requestOutstandHistoryImport` written but
 * never called (commit 9934638f); commit 02219b1c added the call. That is the
 * defect class this file exists for: the module can be perfect and the creator
 * still loses their back-catalogue because nothing invokes it.
 *
 * Coverage:
 *   - success connect          → import queued for the SAVED row (not the raw
 *                                query params), exactly once
 *   - the call is AWAITED      → the response does not resolve before the queue
 *                                does; a floating promise could be frozen off
 *   - import rejects           → connect still succeeds (guarantee #1)
 *   - import returns queued:false → connect still succeeds
 *   - retire-superseded throws → import still runs (independent best-effort legs)
 *   - reconnect (upsert UPDATE) → import gets the refreshed providerAccountId
 *   - failure paths (bad state, upstream error, missing identity) queue nothing
 */
process.env.NEXTAUTH_SECRET = "test-outstand-secret";
process.env.NEXTAUTH_URL = "https://www.rippleugc.com";

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { createOutstandState, OUTSTAND_STATE_COOKIE } from "@/lib/oauth-outstand";

const USER_ID = "user_creator_1";

const requireSessionMock = vi.fn();
const upsertMock = vi.fn();
const campaignFindFirstMock = vi.fn();
const retireMock = vi.fn();
const requestImportMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findFirst: (args: unknown) => campaignFindFirstMock(args) },
    connectedAccount: { upsert: (args: unknown) => upsertMock(args) },
  },
}));

vi.mock("@/lib/encrypt", () => ({
  encrypt: (v: string) => `enc(${v})`,
}));

vi.mock("@/lib/accounts/retire-superseded", () => ({
  retireSupersededAccounts: (a: unknown) => retireMock(a),
}));

vi.mock("@/lib/providers/outstand-import", () => ({
  requestOutstandHistoryImport: (a: unknown) => requestImportMock(a),
}));

const syncPostsMock = vi.fn().mockResolvedValue({ synced: 0, errors: 0 });
vi.mock("@/lib/providers/outstand", () => ({
  syncOutstandPosts: (...a: unknown[]) => syncPostsMock(...a),
}));

// The connect-time sync runs in `after()`. This test file only cares that the
// redirect is unaffected by it, so the queued work is dropped on the floor.
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: () => {} };
});

import { GET } from "@/app/api/oauth/outstand/callback/route";

/** The row `prisma.connectedAccount.upsert` resolves to — what the import
 *  must be handed. Deliberately carries a DIFFERENT providerAccountId shape
 *  than any literal in the query so passing the query param instead fails. */
function savedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "ca_saved_1",
    userId: USER_ID,
    platform: "TIKTOK",
    provider: "OUTSTAND",
    providerAccountId: "acct_from_db",
    platformUserId: "net_1",
    username: "creator",
    ...overrides,
  };
}

function callbackRequest(
  query: Record<string, string>,
  opts: { cookie?: string | null } = {},
) {
  const url = new URL("https://www.rippleugc.com/api/oauth/outstand/callback");
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const headers = new Headers();
  const cookie =
    opts.cookie === undefined
      ? `${OUTSTAND_STATE_COOKIE}=${createOutstandState({
          userId: USER_ID,
          network: "tiktok",
          campaignId: null,
        })}`
      : opts.cookie;
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(url, { headers });
}

const OK_QUERY = {
  success: "true",
  account_id: "acct_from_query",
  network_unique_id: "net_1",
  username: "creator",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  campaignFindFirstMock.mockResolvedValue(null);
  upsertMock.mockResolvedValue(savedRow());
  retireMock.mockResolvedValue({
    retiredAccountIds: [],
    repointedTargetIds: [],
    duplicateTargetIds: [],
  });
  requestImportMock.mockResolvedValue({ queued: true });
});

async function bodyOf(res: Response) {
  return await res.text();
}

describe("outstand callback — history import is actually wired", () => {
  it("queues the import for the SAVED account row, exactly once", async () => {
    const res = await GET(callbackRequest(OK_QUERY));

    expect(requestImportMock).toHaveBeenCalledTimes(1);
    expect(requestImportMock.mock.calls[0][0]).toMatchObject({
      id: "ca_saved_1",
      provider: "OUTSTAND",
      // From the DB row, NOT the `account_id` query param.
      providerAccountId: "acct_from_db",
    });
    expect(await bodyOf(res)).toContain("success=tiktok");
  });

  it("runs the import AFTER the row is written (nothing to import before it exists)", async () => {
    const order: string[] = [];
    upsertMock.mockImplementation(async () => {
      order.push("upsert");
      return savedRow();
    });
    requestImportMock.mockImplementation(async () => {
      order.push("import");
      return { queued: true };
    });

    await GET(callbackRequest(OK_QUERY));

    expect(order).toEqual(["upsert", "import"]);
  });

  it("AWAITS the queue — the response cannot resolve while it is in flight", async () => {
    let release!: () => void;
    requestImportMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ queued: true });
        }),
    );

    let settled = false;
    const pending = GET(callbackRequest(OK_QUERY)).then((r) => {
      settled = true;
      return r;
    });

    // Flush microtasks AND a macrotask turn: if the call were floating (`void`
    // / `after()`), the handler would already have returned by now.
    await new Promise((r) => setTimeout(r, 0));
    expect(requestImportMock).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    release();
    const res = await pending;
    expect(await bodyOf(res)).toContain("success=tiktok");
  });

  it("a REJECTING import never costs the creator their connect", async () => {
    requestImportMock.mockRejectedValue(new Error("outstand 500"));

    const res = await GET(callbackRequest(OK_QUERY));

    expect(requestImportMock).toHaveBeenCalledTimes(1);
    const body = await bodyOf(res);
    expect(body).toContain("success=tiktok");
    expect(body).toContain('\\"success\\":true');
    expect(body).not.toContain("outstand_failed");
  });

  it("a skipped import (queued:false) is still a successful connect", async () => {
    requestImportMock.mockResolvedValue({
      queued: false,
      reason: "recently-imported",
    });

    const res = await GET(callbackRequest(OK_QUERY));

    expect(requestImportMock).toHaveBeenCalledTimes(1);
    expect(await bodyOf(res)).toContain("success=tiktok");
  });

  it("a failing retire-superseded leg does not skip the import", async () => {
    retireMock.mockRejectedValue(new Error("retire blew up"));

    const res = await GET(callbackRequest(OK_QUERY));

    expect(requestImportMock).toHaveBeenCalledTimes(1);
    expect(await bodyOf(res)).toContain("success=tiktok");
  });

  it("a reconnect passes the REFRESHED row, so the window is re-evaluated", async () => {
    upsertMock.mockResolvedValue(
      savedRow({ id: "ca_existing", providerAccountId: "acct_reconnected" }),
    );

    await GET(callbackRequest(OK_QUERY));

    expect(requestImportMock.mock.calls[0][0]).toMatchObject({
      id: "ca_existing",
      providerAccountId: "acct_reconnected",
    });
  });
});

describe("outstand callback — failure paths spend no import", () => {
  it("no state cookie (forged / replayed connect) queues nothing", async () => {
    await GET(callbackRequest(OK_QUERY, { cookie: null }));
    expect(upsertMock).not.toHaveBeenCalled();
    expect(requestImportMock).not.toHaveBeenCalled();
  });

  it("a state minted for ANOTHER creator queues nothing", async () => {
    const foreign = createOutstandState({
      userId: "user_someone_else",
      network: "tiktok",
      campaignId: null,
    });
    await GET(
      callbackRequest(OK_QUERY, {
        cookie: `${OUTSTAND_STATE_COOKIE}=${foreign}`,
      }),
    );
    expect(upsertMock).not.toHaveBeenCalled();
    expect(requestImportMock).not.toHaveBeenCalled();
  });

  it("an upstream error queues nothing", async () => {
    await GET(
      callbackRequest({ error: "access_denied", success: "false" }),
    );
    expect(requestImportMock).not.toHaveBeenCalled();
  });

  it("success with no account identity queues nothing", async () => {
    await GET(callbackRequest({ success: "true", username: "creator" }));
    expect(requestImportMock).not.toHaveBeenCalled();
  });

  it("a failed upsert queues nothing", async () => {
    upsertMock.mockRejectedValue(new Error("db down"));
    const res = await GET(callbackRequest(OK_QUERY));
    expect(requestImportMock).not.toHaveBeenCalled();
    expect(await bodyOf(res)).toContain("outstand_failed");
  });
});

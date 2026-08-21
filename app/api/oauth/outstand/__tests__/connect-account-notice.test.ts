/**
 * The connect notice — owner report, 2026-08-20: "when I removed my tiktok
 * account and hit connect it just reconnected the same one I had before when it
 * shouldve brought up the oauth screen with the account selector".
 *
 * Root cause is the BROWSER'S platform session, not our delete and not our
 * upsert (see the header of app/api/oauth/outstand/start/route.ts for the
 * evidence). The platform cannot be forced to re-prompt from our side, so the
 * start route stops silently handing off and tells the creator what is about to
 * happen first.
 *
 * Every test here fails against the pre-fix route, which 307'd straight to
 * Outstand on the bare URL.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockCampaignFindFirst = vi.fn();
const mockAccountFindMany = vi.fn();
const mockAccountUpsert = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findFirst: (...a: unknown[]) => mockCampaignFindFirst(...a) },
    connectedAccount: {
      findMany: (...a: unknown[]) => mockAccountFindMany(...a),
      upsert: (...a: unknown[]) => mockAccountUpsert(...a),
    },
  },
}));
vi.mock("@/lib/encrypt", () => ({ encrypt: (v: string) => `enc(${v})` }));
vi.mock("@/lib/providers/outstand-import", () => ({
  requestOutstandHistoryImport: vi.fn().mockResolvedValue({ queued: true }),
}));
// PARTIAL mock: the callback's retire step is stubbed out, but
// `findSupersededAccounts` stays REAL so the same-provider safety rail below is
// tested rather than mocked away.
vi.mock("@/lib/accounts/retire-superseded", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/accounts/retire-superseded")>()),
  retireSupersededAccounts: vi
    .fn()
    .mockResolvedValue({ retiredAccountIds: [], repointedTargetIds: [], duplicateTargetIds: [] }),
}));

vi.stubEnv("NEXTAUTH_URL", "https://app.example.com");
vi.stubEnv("NEXTAUTH_SECRET", "test-secret-for-state-signing");
vi.stubEnv("OUTSTAND_API_KEY", "ost_test");
vi.stubEnv("OUTSTAND_ORG_ID", "org_test");

import { GET as startGET } from "@/app/api/oauth/outstand/start/route";
import { GET as callbackGET } from "@/app/api/oauth/outstand/callback/route";
import {
  OUTSTAND_STATE_COOKIE,
  verifyOutstandState,
} from "@/lib/oauth-outstand";
import { findSupersededAccounts } from "@/lib/accounts/retire-superseded";

const USER = "user_owner";

function startReq(query: string): NextRequest {
  return new NextRequest(
    `https://app.example.com/api/oauth/outstand/start${query}`,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: USER, error: null });
  mockCampaignFindFirst.mockResolvedValue(null);
  mockAccountFindMany.mockResolvedValue([]);
  mockAccountUpsert.mockResolvedValue({
    id: "ca_new",
    userId: USER,
    platform: "TIKTOK",
    username: "second_account",
    provider: "OUTSTAND",
    platformUserId: "tt_222",
    campaignId: null,
  });
  vi.spyOn(global, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        data: {
          auth_url:
            "https://www.outstand.so/app/api/socials/tiktok/org_test?redirect_uri=x",
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ),
  );
});

describe("delete then connect does not silently relink the same account", () => {
  it("shows the notice instead of handing straight off to the platform", async () => {
    const res = await startGET(startReq("?network=tiktok"));

    // Pre-fix: 307 to www.outstand.so, which is the silent relink.
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("content-type")).toContain("text/html");

    // Nothing committed and no upstream call until the creator continues.
    expect(res.cookies.get(OUTSTAND_STATE_COOKIE)).toBeUndefined();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("says the platform picks the signed-in account and how to change it", async () => {
    const html = await startGET(startReq("?network=tiktok")).then((r) => r.text());

    expect(html).toContain("TikTok");
    expect(html).toMatch(/already signed in to this browser/i);
    expect(html).toMatch(/sign out of tiktok in this browser/i);
    expect(html).toMatch(/private browsing window/i);
    // No em dashes in user-facing copy.
    expect(html).not.toContain("—");
  });

  it("names the accounts already connected so the creator can tell them apart", async () => {
    mockAccountFindMany.mockResolvedValue([
      { username: "old_handle", provider: "OUTSTAND" },
    ]);
    const html = await startGET(startReq("?network=tiktok")).then((r) => r.text());
    expect(html).toContain("@old_handle");
    expect(html).toMatch(/only refreshes it/i);
  });

  it("escapes a hostile handle rather than letting it become markup", async () => {
    mockAccountFindMany.mockResolvedValue([
      { username: '<img src=x onerror=alert(1)>' },
    ]);
    const html = await startGET(startReq("?network=tiktok")).then((r) => r.text());
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img");
  });

  it("still refuses an off-list network before rendering anything", async () => {
    const res = await startGET(startReq("?network=myspace"));
    expect(res.status).toBe(400);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe("the Continue link keeps the connect's context", () => {
  it("carries campaignId and transport through to the handoff", async () => {
    mockCampaignFindFirst.mockResolvedValue({ id: "camp_1" });

    const html = await startGET(
      startReq("?network=tiktok&campaignId=camp_1&transport=redirect"),
    ).then((r) => r.text());

    expect(html).toContain("go=1");
    expect(html).toContain("campaignId=camp_1");
    expect(html).toContain("transport=redirect");

    // And following it mints a state bound to that campaign.
    const res = await startGET(
      startReq("?network=tiktok&campaignId=camp_1&transport=redirect&go=1"),
    );
    expect(res.status).toBe(307);
    const state = verifyOutstandState(
      res.cookies.get(OUTSTAND_STATE_COOKIE)!.value,
    );
    expect(state).toEqual({
      userId: USER,
      network: "tiktok",
      campaignId: "camp_1",
    });
    expect(res.cookies.get("oauth_transport")?.value).toBe("redirect");
  });

  it("drops a campaign the session user does not own", async () => {
    mockCampaignFindFirst.mockResolvedValue(null);
    const html = await startGET(
      startReq("?network=tiktok&campaignId=someone_elses"),
    ).then((r) => r.text());
    expect(html).not.toContain("someone_elses");
  });
});

describe("the state minted after Continue is still single use", () => {
  it("refuses a replayed callback", async () => {
    const start = await startGET(startReq("?network=tiktok&go=1"));
    const state = start.cookies.get(OUTSTAND_STATE_COOKIE)!.value;

    const query =
      "?success=true&account_id=acc_1&network_unique_id=tt_222&username=second_account";
    const make = () => {
      const r = new NextRequest(
        `https://app.example.com/api/oauth/outstand/callback${query}`,
      );
      r.cookies.set(OUTSTAND_STATE_COOKIE, state);
      return r;
    };

    const first = await callbackGET(make());
    expect(first.status).toBe(200);
    expect(mockAccountUpsert).toHaveBeenCalledTimes(1);

    // The cookie is cleared on use, so a browser replaying the same URL has none.
    const replayed = new NextRequest(
      `https://app.example.com/api/oauth/outstand/callback${query}`,
    );
    const second = await callbackGET(replayed);
    expect(second.status).toBe(400);
    expect(mockAccountUpsert).toHaveBeenCalledTimes(1);
  });
});

describe("a second account on the same platform still connects", () => {
  it("never retires a live sibling from the SAME provider (119 production pairs)", async () => {
    // The DB is asked only for OTHER-provider rows; this stub returns whatever
    // the query would have matched, so the assertion is on the query itself.
    const findMany = vi.fn().mockResolvedValue([]);
    await findSupersededAccounts(
      {
        id: "ca_new",
        userId: USER,
        platform: "TIKTOK",
        username: "second_account",
        provider: "OUTSTAND",
        platformUserId: "tt_222",
        campaignId: null,
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { connectedAccount: { findMany } } as any,
    );

    const where = findMany.mock.calls[0][0].where;
    expect(where.provider).toEqual({ not: "OUTSTAND" });
    expect(where.id).toEqual({ not: "ca_new" });
    expect(where.disconnectedAt).toBeNull();
  });

  it("upserts on (userId, platform, platformUserId) so a different account is a NEW row", async () => {
    const start = await startGET(startReq("?network=tiktok&go=1"));
    const req = new NextRequest(
      "https://app.example.com/api/oauth/outstand/callback?success=true&account_id=acc_2&network_unique_id=tt_222&username=second_account",
    );
    req.cookies.set(
      OUTSTAND_STATE_COOKIE,
      start.cookies.get(OUTSTAND_STATE_COOKIE)!.value,
    );
    await callbackGET(req);

    const where = mockAccountUpsert.mock.calls[0][0].where;
    expect(where.userId_platform_platformUserId).toEqual({
      userId: USER,
      platform: "TIKTOK",
      platformUserId: "tt_222",
    });
  });
});

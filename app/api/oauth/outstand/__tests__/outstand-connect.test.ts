/**
 * Outstand connect — the five things that must hold before creators reconnect.
 *
 *  1. A successful return attaches the account to the RIGHT user.
 *  2. A forged, tampered, cross-user OR REPLAYED state is rejected.
 *  3. Reconnecting an existing account UPDATES the row, never duplicates it.
 *  4. The `?error=` branch renders a real message, not a blank page or a 500.
 *  5. An unknown network is refused.
 *
 * Real handlers, mocked deps.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockCampaignFindFirst = vi.fn();
const mockAccountUpsert = vi.fn();
const mockAccountFindMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findFirst: (...a: unknown[]) => mockCampaignFindFirst(...a) },
    connectedAccount: {
      upsert: (...a: unknown[]) => mockAccountUpsert(...a),
      findMany: (...a: unknown[]) => mockAccountFindMany(...a),
    },
  },
}));

vi.mock("@/lib/encrypt", () => ({
  encrypt: (v: string) => `enc(${v})`,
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

import { GET as startGET } from "@/app/api/oauth/outstand/start/route";
import { GET as callbackGET } from "@/app/api/oauth/outstand/callback/route";
import {
  OUTSTAND_STATE_COOKIE,
  createOutstandState,
  verifyOutstandState,
} from "@/lib/oauth-outstand";

const USER = "user_owner";
const OTHER_USER = "user_attacker";

function callbackReq(query: string, stateCookie?: string): NextRequest {
  const req = new NextRequest(
    `https://app.example.com/api/oauth/outstand/callback${query}`,
  );
  if (stateCookie) req.cookies.set(OUTSTAND_STATE_COOKIE, stateCookie);
  return req;
}

const SUCCESS_QUERY =
  "?success=true&account_id=acc_123&network_unique_id=17801234&username=brand";

/** The state a real start route would have minted for USER on instagram. */
function goodState(campaignId: string | null = null) {
  return createOutstandState({ userId: USER, network: "instagram", campaignId });
}

/** Follow the redirect the handler produced, whether 302 or the popup bridge. */
async function destinationOf(res: Response): Promise<string> {
  const loc = res.headers.get("location");
  if (loc) return loc;
  return await res.text(); // popup HTML bridge embeds the target + error
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: USER, error: null });
  mockCampaignFindFirst.mockResolvedValue(null);
  mockAccountUpsert.mockResolvedValue({ id: "ca_1" });
  mockAccountFindMany.mockResolvedValue([]);
  vi.spyOn(global, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        success: true,
        data: {
          auth_url:
            "https://www.outstand.so/app/api/socials/instagram/org_test?redirect_uri=https%3A%2F%2Fapp.example.com%2Fapi%2Foauth%2Foutstand%2Fcallback",
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ),
  );
});

describe("outstand start", () => {
  it("refuses an unknown network without minting state or calling Outstand", async () => {
    const res = await startGET(
      new NextRequest(
        "https://app.example.com/api/oauth/outstand/start?network=myspace",
      ),
    );
    expect(res.status).toBe(400);
    expect(res.cookies.get(OUTSTAND_STATE_COOKIE)).toBeUndefined();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it.each(["instagram", "tiktok", "youtube", "facebook"])(
    "accepts the supported network %s",
    async (network) => {
      const res = await startGET(
        new NextRequest(
          `https://app.example.com/api/oauth/outstand/start?network=${network}&go=1`,
        ),
      );
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("www.outstand.so");
    },
  );

  it("redirects to Outstand and mints a state bound to the session user", async () => {
    const res = await startGET(
      new NextRequest(
        "https://app.example.com/api/oauth/outstand/start?network=instagram&go=1",
      ),
    );
    expect(res.headers.get("location")).toContain(
      "https://www.outstand.so/app/api/socials/instagram/org_test",
    );

    const cookie = res.cookies.get(OUTSTAND_STATE_COOKIE);
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe("lax");

    const state = verifyOutstandState(cookie!.value);
    expect(state).toEqual({
      userId: USER,
      network: "instagram",
      campaignId: null,
    });
  });

  it("falls back to the documented URL when the auth-url API fails", async () => {
    vi.spyOn(global, "fetch").mockResolvedValue(
      new Response("boom", { status: 500 }),
    );
    const res = await startGET(
      new NextRequest(
        "https://app.example.com/api/oauth/outstand/start?network=tiktok&go=1",
      ),
    );
    expect(res.headers.get("location")).toContain(
      "https://www.outstand.so/app/api/socials/tiktok/org_test",
    );
  });

  it("never redirects to an off-host URL the API hands back", async () => {
    vi.spyOn(global, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          data: { auth_url: "https://evil.example.com/steal" },
        }),
        { status: 200 },
      ),
    );
    const res = await startGET(
      new NextRequest(
        "https://app.example.com/api/oauth/outstand/start?network=instagram&go=1",
      ),
    );
    expect(res.headers.get("location")).not.toContain("evil.example.com");
    expect(res.headers.get("location")).toContain("www.outstand.so");
  });
});

describe("outstand callback — attaches to the right user", () => {
  it("writes the row for the SESSION user, with account_id in providerAccountId", async () => {
    const res = await callbackGET(callbackReq(SUCCESS_QUERY, goodState()));
    expect(mockAccountUpsert).toHaveBeenCalledTimes(1);

    const arg = mockAccountUpsert.mock.calls[0][0];
    expect(arg.where).toEqual({
      userId_platform_platformUserId: {
        userId: USER,
        platform: "INSTAGRAM",
        platformUserId: "17801234",
      },
    });
    expect(arg.create.userId).toBe(USER);
    expect(arg.create.provider).toBe("OUTSTAND");
    // The Outstand account id lives in providerAccountId — the column PFM rows
    // already use for the provider's own handle, which publishing targets.
    expect(arg.create.providerAccountId).toBe("acc_123");
    expect(arg.create.platformUserId).toBe("17801234");
    expect(arg.create.username).toBe("brand");
    // No real credential is ever stored; Outstand holds it.
    expect(arg.create.accessToken).toBe("enc(outstand:acc_123)");
    expect(await destinationOf(res)).toContain("success=instagram");
  });

  it("ignores any user id in the query — the session decides", async () => {
    await callbackGET(
      callbackReq(`${SUCCESS_QUERY}&userId=${OTHER_USER}`, goodState()),
    );
    const arg = mockAccountUpsert.mock.calls[0][0];
    expect(arg.create.userId).toBe(USER);
    expect(JSON.stringify(arg)).not.toContain(OTHER_USER);
  });

  it("attaches to a campaign only after re-checking ownership", async () => {
    mockCampaignFindFirst.mockResolvedValue({ id: "camp_1" });
    await callbackGET(callbackReq(SUCCESS_QUERY, goodState("camp_1")));
    expect(mockCampaignFindFirst).toHaveBeenCalledWith({
      where: { id: "camp_1", userId: USER },
      select: { id: true },
    });
    expect(mockAccountUpsert.mock.calls[0][0].create.campaignId).toBe("camp_1");
  });

  it("drops a campaign the session user does not own", async () => {
    mockCampaignFindFirst.mockResolvedValue(null); // not theirs
    await callbackGET(callbackReq(SUCCESS_QUERY, goodState("camp_foreign")));
    expect(mockAccountUpsert.mock.calls[0][0].create.campaignId).toBeUndefined();
  });
});

describe("outstand callback — state cannot be forged or replayed", () => {
  it("rejects a callback with no state at all", async () => {
    const res = await callbackGET(callbackReq(SUCCESS_QUERY));
    expect(mockAccountUpsert).not.toHaveBeenCalled();
    expect(await destinationOf(res)).toContain("outstand_state_invalid");
  });

  it("rejects a hand-rolled state that was never signed by us", async () => {
    const forged = Buffer.from(
      JSON.stringify({ u: USER, n: "instagram", c: null, r: "x", t: Date.now() }),
      "utf8",
    ).toString("base64url");
    const res = await callbackGET(
      callbackReq(SUCCESS_QUERY, `${forged}.notarealsignature`),
    );
    expect(mockAccountUpsert).not.toHaveBeenCalled();
    expect(await destinationOf(res)).toContain("outstand_state_invalid");
  });

  it("rejects a state whose payload was tampered with after signing", async () => {
    const valid = goodState();
    const [body, sig] = valid.split(".");
    const decoded = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    decoded.u = OTHER_USER; // swap the user, keep the original signature
    const tampered = `${Buffer.from(
      JSON.stringify(decoded),
      "utf8",
    ).toString("base64url")}.${sig}`;

    const res = await callbackGET(callbackReq(SUCCESS_QUERY, tampered));
    expect(mockAccountUpsert).not.toHaveBeenCalled();
    expect(await destinationOf(res)).toContain("outstand_state_invalid");
  });

  it("rejects a VALIDLY SIGNED state minted for a different creator", async () => {
    // The exact cross-user attack: an attacker replays a state we really did
    // sign, but for someone else. Signature passes; the session check does not.
    const otherUsersState = createOutstandState({
      userId: OTHER_USER,
      network: "instagram",
      campaignId: null,
    });
    const res = await callbackGET(callbackReq(SUCCESS_QUERY, otherUsersState));
    expect(mockAccountUpsert).not.toHaveBeenCalled();
    expect(await destinationOf(res)).toContain("outstand_state_invalid");
  });

  it("rejects an expired state", async () => {
    const state = goodState();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60 * 1000);
    const res = await callbackGET(callbackReq(SUCCESS_QUERY, state));
    vi.mocked(Date.now).mockRestore();
    expect(mockAccountUpsert).not.toHaveBeenCalled();
    expect(await destinationOf(res)).toContain("outstand_state_invalid");
  });

  it("REPLAY: the state cookie is cleared on use, so the same URL fails twice", async () => {
    const state = goodState();
    const first = await callbackGET(callbackReq(SUCCESS_QUERY, state));
    expect(mockAccountUpsert).toHaveBeenCalledTimes(1);
    // The response deletes the cookie, so the browser cannot present it again.
    const cleared = first.cookies.get(OUTSTAND_STATE_COOKIE);
    expect(cleared?.value ?? "").toBe("");

    // Replaying the identical callback URL now arrives with no state.
    const second = await callbackGET(callbackReq(SUCCESS_QUERY));
    expect(mockAccountUpsert).toHaveBeenCalledTimes(1); // still one write
    expect(await destinationOf(second)).toContain("outstand_state_invalid");
  });

  it("clears the state cookie on the failure branch too", async () => {
    const res = await callbackGET(
      callbackReq("?error=access_denied", goodState()),
    );
    expect(res.cookies.get(OUTSTAND_STATE_COOKIE)?.value ?? "").toBe("");
  });
});

describe("outstand callback — reconnect updates, never duplicates", () => {
  it("uses the unique key so a second connect is an UPDATE of the same row", async () => {
    await callbackGET(callbackReq(SUCCESS_QUERY, goodState()));
    await callbackGET(callbackReq(SUCCESS_QUERY, goodState()));

    expect(mockAccountUpsert).toHaveBeenCalledTimes(2);
    // Both writes address the SAME row via @@unique([userId, platform, platformUserId]).
    const [a, b] = mockAccountUpsert.mock.calls.map((c) => c[0].where);
    expect(a).toEqual(b);
    // prisma.create is never used — there is no path that inserts a second row.
    expect(mockAccountUpsert.mock.calls[1][0].update).toMatchObject({
      provider: "OUTSTAND",
      providerAccountId: "acc_123",
      username: "brand",
      disconnectedAt: null,
      needsReauthAt: null,
    });
  });

  it("re-points providerAccountId when Outstand issues a new account id", async () => {
    await callbackGET(
      callbackReq(
        "?success=true&account_id=acc_NEW&network_unique_id=17801234&username=brand",
        goodState(),
      ),
    );
    const arg = mockAccountUpsert.mock.calls[0][0];
    expect(arg.where.userId_platform_platformUserId.platformUserId).toBe(
      "17801234",
    );
    expect(arg.update.providerAccountId).toBe("acc_NEW");
  });
});

describe("outstand callback — the ?error= branch is legible", () => {
  it.each([
    ["access_denied", "cancelled"],
    ["token_expired", "expired"],
    ["something_odd", "could not connect"],
  ])("renders a real message for %s", async (upstream, expected) => {
    const res = await callbackGET(
      callbackReq(`?error=${upstream}`, goodState()),
    );
    expect(res.status).toBeLessThan(500);
    const dest = await destinationOf(res);
    expect(dest).toContain("outstand_failed");
    const message = decodeURIComponent(dest).toLowerCase();
    expect(message).toContain(expected);
    expect(mockAccountUpsert).not.toHaveBeenCalled();
  });

  it("never echoes the upstream error text back to the browser", async () => {
    const res = await callbackGET(
      callbackReq(
        `?error=${encodeURIComponent("<script>alert(1)</script>")}`,
        goodState(),
      ),
    );
    const dest = decodeURIComponent(await destinationOf(res));
    expect(dest).not.toContain("<script>alert(1)</script>");
  });

  it("treats a missing success flag as a failure, not a crash", async () => {
    const res = await callbackGET(callbackReq("?foo=bar", goodState()));
    expect(res.status).toBeLessThan(500);
    expect(await destinationOf(res)).toContain("outstand_failed");
    expect(mockAccountUpsert).not.toHaveBeenCalled();
  });

  it("fails legibly when success=true carries no account identity", async () => {
    const res = await callbackGET(callbackReq("?success=true", goodState()));
    expect(res.status).toBeLessThan(500);
    const dest = decodeURIComponent(await destinationOf(res));
    expect(dest).toContain("outstand_failed");
    expect(dest.toLowerCase()).toContain("did not send back");
    expect(mockAccountUpsert).not.toHaveBeenCalled();
  });

  it("does not 500 when the database write throws", async () => {
    mockAccountUpsert.mockRejectedValue(new Error("db down"));
    const res = await callbackGET(callbackReq(SUCCESS_QUERY, goodState()));
    expect(res.status).toBeLessThan(500);
    expect(decodeURIComponent(await destinationOf(res)).toLowerCase()).toContain(
      "could not save",
    );
  });
});

describe("outstand callback — the written message reaches the creator", () => {
  it("puts a real sentence on the redirect AND on the popup completion signal", async () => {
    const res = await callbackGET(
      callbackReq("?error=access_denied", goodState()),
    );
    const body = await res.text();
    // Popup bridge: the sentence must ride the postMessage/localStorage
    // payload. Without it the opener has only `outstand_failed` to show.
    expect(body).toContain('"message"');
    expect(body.toLowerCase()).toContain("cancelled the connection");
  });

  it("carries campaignId through a campaign-scoped connect", async () => {
    mockCampaignFindFirst.mockResolvedValue({ id: "camp_9" });
    const res = await callbackGET(callbackReq(SUCCESS_QUERY, goodState("camp_9")));
    expect(mockAccountUpsert.mock.calls[0][0].create.campaignId).toBe("camp_9");
    expect(await destinationOf(res)).toContain("/campaigns/camp_9");
  });
});

describe("outstand start notice — the wording matches what a reconnect does", () => {
  const noticeReq = () =>
    new NextRequest(
      "https://app.example.com/api/oauth/outstand/start?network=instagram",
    );

  it("calls an account already on OUTSTAND refreshed", async () => {
    mockAccountFindMany.mockResolvedValue([
      { username: "brand", provider: "OUTSTAND" },
    ]);
    const html = await (await startGET(noticeReq())).text();
    expect(html).toContain("@brand");
    expect(html).toContain("only refreshes it");
    expect(html).not.toContain("replaces it");
  });

  it("calls an account on another provider replaced, not refreshed", async () => {
    // Connecting HERE writes a new OUTSTAND row and retires the old one, so
    // "refreshed" would be a lie. But the old row may still be publishing
    // perfectly well, so the copy must not claim it is broken either.
    mockAccountFindMany.mockResolvedValue([
      { username: "legacy", provider: "POST_FOR_ME" },
    ]);
    const html = await (await startGET(noticeReq())).text();
    expect(html).toContain("@legacy");
    expect(html).toContain("replaces that connection");
    expect(html).not.toContain("only refreshes it");
    // The old wording called a working Post-for-Me connection dead.
    expect(html).not.toContain("cannot post any more");
  });

  it("describes each one correctly when the creator has both", async () => {
    mockAccountFindMany.mockResolvedValue([
      { username: "fresh", provider: "OUTSTAND" },
      { username: "legacy", provider: "POST_FOR_ME" },
    ]);
    const html = await (await startGET(noticeReq())).text();
    expect(html).toContain("only refreshes it");
    expect(html).toContain("replaces that connection");
    // The refreshed sentence names only the OUTSTAND handle.
    const refreshed = html.slice(0, html.indexOf("only refreshes it"));
    expect(refreshed).toContain("@fresh");
    expect(refreshed).not.toContain("@legacy");
  });

  it("is still script-free and mints nothing", async () => {
    vi.stubEnv("NON_ADMIN_PROVIDER", "OUTSTAND");
    mockAccountFindMany.mockResolvedValue([
      { username: "legacy", provider: "POST_FOR_ME" },
    ]);
    const res = await startGET(noticeReq());
    expect(res.status).toBe(200);
    expect((await res.text()).toLowerCase()).not.toContain("<script");
    expect(res.cookies.get(OUTSTAND_STATE_COOKIE)).toBeUndefined();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("keeps campaignId on the Continue link", async () => {
    vi.stubEnv("NON_ADMIN_PROVIDER", "OUTSTAND");
    mockCampaignFindFirst.mockResolvedValue({ id: "camp_1" });
    mockAccountFindMany.mockResolvedValue([]);
    const html = await (
      await startGET(
        new NextRequest(
          "https://app.example.com/api/oauth/outstand/start?network=instagram&campaignId=camp_1",
        ),
      )
    ).text();
    expect(html).toContain("campaignId=camp_1");
    expect(html).toContain("go=1");
  });
});

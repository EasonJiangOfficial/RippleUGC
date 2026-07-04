/**
 * Tests for lib/oauth-pfm-return — the pfm_return cookie that carries the
 * connected platform + campaign across PFM's param-less Quickstart redirect.
 *
 * Added alongside the Facebook integration: FACEBOOK must round-trip through
 * the cookie exactly like IG/TikTok/YouTube (the callback recovers the
 * platform from it), and junk platforms must still be rejected (the cookie
 * is attacker-writable in principle — validation is the trust boundary).
 */
import { describe, it, expect } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import {
  PFM_CONFIRM_PARAM,
  parsePfmCallbackParams,
  safePfmReturnUrl,
  pfmAccountChoiceInterstitial,
  readPfmReturnCookie,
  setPfmReturnCookie,
  type PfmReturn,
} from "@/lib/oauth-pfm-return";

/** Write the cookie with the real setter, then re-read it with the reader. */
function roundTrip(data: PfmReturn): PfmReturn | null {
  const res = NextResponse.next();
  setPfmReturnCookie(res, data);
  const raw = res.cookies.get("pfm_return")!.value;
  const req = new NextRequest("https://app.example.com/api/oauth/post-for-me/callback", {
    headers: { cookie: `pfm_return=${encodeURIComponent(raw)}` },
  });
  return readPfmReturnCookie(req);
}

function readRaw(rawValue: string): PfmReturn | null {
  const req = new NextRequest("https://app.example.com/x", {
    headers: { cookie: `pfm_return=${encodeURIComponent(rawValue)}` },
  });
  return readPfmReturnCookie(req);
}

describe("pfm_return cookie round-trip", () => {
  it.each(["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"] as const)(
    "round-trips platform %s",
    (platform) => {
      expect(roundTrip({ platform, campaignId: null })).toEqual({
        platform,
        campaignId: null,
      });
    },
  );

  it("round-trips FACEBOOK with a campaignId", () => {
    expect(
      roundTrip({ platform: "FACEBOOK", campaignId: "camp-7" }),
    ).toEqual({ platform: "FACEBOOK", campaignId: "camp-7" });
  });
});

describe("pfm_return cookie validation", () => {
  it("rejects an unknown platform", () => {
    expect(
      readRaw(JSON.stringify({ platform: "MYSPACE", campaignId: null })),
    ).toBeNull();
  });

  it("rejects a lowercase facebook slug (canonical enum value only)", () => {
    expect(
      readRaw(JSON.stringify({ platform: "facebook", campaignId: null })),
    ).toBeNull();
  });

  it("rejects malformed JSON", () => {
    expect(readRaw("{not json")).toBeNull();
  });

  it("rejects a non-string campaignId", () => {
    expect(
      readRaw(JSON.stringify({ platform: "FACEBOOK", campaignId: 42 })),
    ).toBeNull();
  });

  it("returns null when the cookie is absent", () => {
    const req = new NextRequest("https://app.example.com/x");
    expect(readPfmReturnCookie(req)).toBeNull();
  });
});


describe("pfmAccountChoiceInterstitial", () => {
  it("returns HTML with confirm link for Instagram", () => {
    const req = new NextRequest(
      "https://app.example.com/api/oauth/instagram?campaignId=c1",
    );
    const res = pfmAccountChoiceInterstitial(req, "INSTAGRAM");
    expect(res.headers.get("content-type")).toContain("text/html");
    return res.text().then((body) => {
      expect(body).toContain("Confirm the Instagram account first");
      expect(body).toContain(`${PFM_CONFIRM_PARAM}=1`);
    });
  });
});

describe("parsePfmCallbackParams", () => {
  it("parses accountIds from query params", () => {
    const req = new NextRequest(
      "https://app.example.com/api/oauth/post-for-me/callback?accountIds=sa_1&accountIds=sa_2&platform=TIKTOK",
      {
        headers: {
          cookie: 'pfm_return=' + encodeURIComponent(JSON.stringify({ platform: "INSTAGRAM", campaignId: "c1" })),
        },
      },
    );
    const parsed = parsePfmCallbackParams(req, ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"]);
    expect(parsed.platformParam).toBe("TIKTOK");
    expect(parsed.providerAccountIds).toEqual(["sa_1", "sa_2"]);
    expect(parsed.campaignIdRaw).toBe("c1");
  });

  it("detects explicit PFM failure via isSuccess=false", () => {
    const req = new NextRequest(
      "https://app.example.com/api/oauth/post-for-me/callback?isSuccess=false&error=denied",
    );
    const parsed = parsePfmCallbackParams(req, ["INSTAGRAM"]);
    expect(parsed.isExplicitFailure).toBe(true);
    expect(parsed.providerError).toBe("denied");
  });
});


describe("safePfmReturnUrl", () => {
  it("allows relative paths", () => {
    expect(safePfmReturnUrl("/campaigns/c1")).toBe("/campaigns/c1");
  });

  it("rejects open-redirect shaped values", () => {
    expect(safePfmReturnUrl("@evil.com/path")).toBe("/accounts");
    expect(safePfmReturnUrl("//evil.com")).toBe("/accounts");
    expect(safePfmReturnUrl("https://evil.com")).toBe("/accounts");
  });
});

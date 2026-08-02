/**
 * oauth-telemetry — one structured, greppable line per OAuth failure branch.
 *
 * The reported "it doesn't do anything" symptom was un-triageable because the
 * failure branches were invisible in logs (a bare JSON 401 with no marker, a
 * CSP-blocked script with no report-uri). This logger emits a single
 * `evt=oauth_failure` JSON line per branch so each failure population can be
 * counted from Vercel logs with a grep instead of guessing from HTTP status.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  logOAuthFailure,
  logOAuthStart,
  sendOAuthBeacon,
  OAUTH_FAILURE_BRANCHES,
  OAUTH_TELEMETRY_ENDPOINT,
} from "@/lib/oauth-telemetry";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("logOAuthFailure", () => {
  it("emits exactly ONE console.warn with a single-line JSON carrying evt + branch", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    logOAuthFailure({ branch: "session_absent", platform: "instagram" });
    expect(warn).toHaveBeenCalledTimes(1);
    const [, json] = warn.mock.calls[0] as [string, string];
    const parsed = JSON.parse(json);
    expect(parsed.evt).toBe("oauth_failure");
    expect(parsed.branch).toBe("session_absent");
    expect(parsed.platform).toBe("instagram");
    expect(typeof parsed.ts).toBe("number");
    // Single-line — no embedded newline that would split the log record.
    expect(json).not.toContain("\n");
  });

  it("threads transport, userId, reason and detail when supplied", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    logOAuthFailure({
      branch: "wrong_platform",
      platform: "youtube",
      transport: "redirect",
      userId: "u1",
      reason: "no channel",
      detail: "generic",
    });
    const [, json] = warn.mock.calls[0] as [string, string];
    const parsed = JSON.parse(json);
    expect(parsed).toMatchObject({
      evt: "oauth_failure",
      branch: "wrong_platform",
      platform: "youtube",
      transport: "redirect",
      userId: "u1",
      reason: "no channel",
      detail: "generic",
    });
  });

  it("tolerates a null platform", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    logOAuthFailure({ branch: "webview_blocked", platform: null });
    const [, json] = warn.mock.calls[0] as [string, string];
    expect(JSON.parse(json).platform).toBeNull();
  });
});

describe("OAUTH_FAILURE_BRANCHES — the closed set the sink validates against", () => {
  // The union type and the runtime Set must move together: the Set is what the
  // beacon sink checks, so a branch added to the type alone is silently dropped
  // by the sink and a branch that only reaches the Set has no compile-time home.
  it.each([
    "connect_timeout",
    "start_no_callback",
    "popup_blocked_fallback",
    "opener_null_selfnav",
  ])("contains %s", (branch) => {
    expect(OAUTH_FAILURE_BRANCHES.has(branch)).toBe(true);
  });
});

describe("logOAuthStart — the denominator", () => {
  it("emits exactly ONE single-line console.log with evt=oauth_start", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    logOAuthStart({
      platform: "instagram",
      transport: "popup",
      provider: "POST_FOR_ME",
      campaignScoped: true,
      userId: "u1",
    });
    expect(log).toHaveBeenCalledTimes(1);
    const [, json] = log.mock.calls[0] as [string, string];
    expect(json).not.toContain("\n");
    expect(JSON.parse(json)).toMatchObject({
      evt: "oauth_start",
      platform: "instagram",
      transport: "popup",
      provider: "POST_FOR_ME",
      campaignScoped: true,
      userId: "u1",
    });
    expect(typeof JSON.parse(json).ts).toBe("number");
  });

  it("omits optional fields it was not given", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    logOAuthStart({ platform: "tiktok", transport: "redirect" });
    const [, json] = log.mock.calls[0] as [string, string];
    const parsed = JSON.parse(json);
    expect(parsed).toEqual({
      evt: "oauth_start",
      platform: "tiktok",
      transport: "redirect",
      ts: expect.any(Number),
    });
  });
});

describe("sendOAuthBeacon", () => {
  it("hands the JSON payload to the injected transport at the sink endpoint", () => {
    const send = vi.fn();
    expect(
      sendOAuthBeacon(
        { branch: "connect_timeout", platform: "instagram", transport: "popup" },
        send,
      ),
    ).toBe(true);
    expect(send).toHaveBeenCalledWith(
      OAUTH_TELEMETRY_ENDPOINT,
      JSON.stringify({
        branch: "connect_timeout",
        platform: "instagram",
        transport: "popup",
      }),
    );
  });

  it("returns false instead of throwing when there is no sendBeacon (SSR / jsdom)", () => {
    expect(() =>
      sendOAuthBeacon({ branch: "connect_timeout", platform: null }),
    ).not.toThrow();
    expect(sendOAuthBeacon({ branch: "connect_timeout", platform: null })).toBe(
      false,
    );
  });

  it("swallows a throwing transport — telemetry never breaks the caller", () => {
    expect(
      sendOAuthBeacon({ branch: "connect_timeout", platform: "tiktok" }, () => {
        throw new Error("blocked");
      }),
    ).toBe(false);
  });
});

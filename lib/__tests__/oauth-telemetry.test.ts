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
import { logOAuthFailure } from "@/lib/oauth-telemetry";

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

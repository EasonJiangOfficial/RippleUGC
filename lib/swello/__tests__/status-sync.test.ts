import { expect, it } from "vitest";
import { facebookCrosspostRetryWhere, safeSwelloPostUrl, statusReadFailureTelemetry } from "../status-sync";
import { SwelloError } from "../errors";
it.each([
  ["https://www.instagram.com/reel/abc/?access_token=secret#secret", "instagram", "https://www.instagram.com/reel/abc/"],
  ["https://user:secret@instagram.com/reel/abc/", "instagram", null],
  ["https://instagram.com.evil.invalid/reel/abc/", "instagram", null],
  ["https://instagram.com/redirect/secret", "instagram", null],
  ["https://www.youtube.com/watch?v=abcdefghijk&key=secret", "youtube", "https://www.youtube.com/watch?v=abcdefghijk"],
  ["https://www.instagram.com/reel/abc/", "tiktok", null],
  ["javascript:alert(1)", "instagram", null],
  ["https://facebook.com/123", "facebook", null],
])("sanitizes %s only for its platform", (url, platform, expected) => {
  expect(safeSwelloPostUrl(url, platform!)).toBe(expected);
});

it("scopes late Facebook linkage to one eligible published Instagram target", () => {
  expect(facebookCrosspostRetryWhere({ userId: "owner", accountId: "ig-account" })).toEqual({
    remoteStatus: "posted",
    accountMapping: { platform: "INSTAGRAM", connectedAccountId: "ig-account" },
    scheduledPost: { userId: "owner", targets: { some: {
      connectedAccountId: "ig-account", status: "PUBLISHED", igFacebookCrosspost: true,
      facebookCrosspostPlatformPost: { is: null }, connectedAccount: { boostedFacebookScrapeUrl: { not: null } },
    } } },
  });
});

it.each([
  [new SwelloError("TIMEOUT", "READ_FAILED"), { kind: "TIMEOUT", status: null }],
  [new SwelloError("HTTP", "READ_FAILED", 503, null, { token: "private" }), { kind: "HTTP", status: 503 }],
  [new SwelloError("INVALID_RESPONSE", "READ_FAILED", 200, null, { caption: "private" }), { kind: "INVALID_RESPONSE", status: 200 }],
  [new Error("private transport details"), { kind: "UNEXPECTED", status: null }],
])("reduces provider read failures to sanitized telemetry", (error, expected) => {
  const telemetry = statusReadFailureTelemetry(error);
  expect(telemetry).toEqual(expected);
  expect(JSON.stringify(telemetry)).not.toMatch(/private|token|caption/);
});

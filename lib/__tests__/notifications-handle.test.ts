/**
 * Every handle rendered into an outbound email goes through
 * `formatHandle` (lib/platform-display.ts) so it carries exactly one "@".
 *
 * WHY: YouTube's own handle format INCLUDES the "@", so a YOUTUBE
 * ConnectedAccount row stores "@writingwitheason" while every other platform
 * stores the bare handle. The three email renderers here each concatenated
 * `@${username}`, which produced "@@writingwitheason" for the affected
 * accounts. Email is the worst surface for this class of bug: it is delivered
 * once and cannot be corrected after the fact.
 *
 * The stored column is deliberately NOT normalized
 * (lib/accounts/retire-superseded.ts matches on it), so both shapes reach
 * these renderers permanently — this is a display-layer invariant, not a
 * migration that can retire it.
 *
 * We mock the outbox boundary and the suppression lookup, then inspect the
 * enqueued HTML — the same idiom as notifications-retry-link.test.ts.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const { enqueueMock } = vi.hoisted(() => ({ enqueueMock: vi.fn() }));

vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: enqueueMock,
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: async () => ({ emailDeliveryStatus: "ok" }) },
  },
}));
vi.mock("@/lib/email/direct-send", () => ({ sendEmailNow: vi.fn() }));

import {
  sendTokenExpiryEmail,
  sendWarmupReminderEmail,
  sendFailureEmail,
  type TargetSummary,
} from "@/lib/notifications";

/** The HTML of the single enqueued email. */
function enqueuedHtml(): string {
  expect(enqueueMock).toHaveBeenCalledTimes(1);
  return enqueueMock.mock.calls[0][0].html as string;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_SECRET = "test-nextauth-secret-aaaaaaaaaaaaaaaaaaaa";
  process.env.NEXTAUTH_URL = "https://app.test";
  enqueueMock.mockResolvedValue({ outboxId: "ob_1", deduped: false });
});

describe("sendTokenExpiryEmail — account column", () => {
  it("renders a stored YouTube handle with one @", async () => {
    await sendTokenExpiryEmail("creator@test.com", [
      { platform: "YOUTUBE", username: "@writingwitheason", daysUntilExpiry: 3 },
    ]);
    const html = enqueuedHtml();
    expect(html).toContain("@writingwitheason");
    expect(html).not.toMatch(/@@/);
  });

  it("still adds the @ to the bare handles other platforms store", async () => {
    await sendTokenExpiryEmail("creator@test.com", [
      { platform: "INSTAGRAM", username: "jake.eats", daysUntilExpiry: 0 },
    ]);
    expect(enqueuedHtml()).toContain("@jake.eats");
  });

  it("normalizes every row when one email lists several accounts", async () => {
    await sendTokenExpiryEmail("creator@test.com", [
      { platform: "YOUTUBE", username: "@writingwitheason", daysUntilExpiry: 1 },
      { platform: "TIKTOK", username: "jakeeats", daysUntilExpiry: 5 },
    ]);
    const html = enqueuedHtml();
    expect(html).toContain("@writingwitheason");
    expect(html).toContain("@jakeeats");
    expect(html).not.toMatch(/@@/);
  });
});

describe("sendWarmupReminderEmail — accounts list", () => {
  it("renders a stored YouTube handle with one @", async () => {
    await sendWarmupReminderEmail("creator@test.com", "sp_1", "Summer", [
      { platform: "YOUTUBE", username: "@writingwitheason" },
    ]);
    const html = enqueuedHtml();
    expect(html).toContain("@writingwitheason");
    expect(html).not.toMatch(/@@/);
  });

  /**
   * Adversarial: this row IS html-escaped (`esc(formatHandle(...))`) and the
   * fix must not have moved the escape to the wrong side of the format call.
   * A handle is creator-controlled text landing in an HTML email body.
   */
  it("still escapes a hostile handle after normalizing it", async () => {
    await sendWarmupReminderEmail("creator@test.com", "sp_1", "Summer", [
      { platform: "INSTAGRAM", username: '@<img src=x onerror="alert(1)">' },
    ]);
    const html = enqueuedHtml();
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
    expect(html).not.toMatch(/@@/);
  });
});

describe("sendFailureEmail — per-target row", () => {
  it("renders a stored YouTube handle with one @ on the non-linked row", async () => {
    const targets: TargetSummary[] = [
      {
        platform: "YOUTUBE",
        username: "@writingwitheason",
        // FAILED → no deep link, so the row renders the <span> branch.
        status: "FAILED",
        platformPostId: null,
      },
    ];
    await sendFailureEmail("creator@test.com", "sp_42", targets);
    const html = enqueuedHtml();
    expect(html).toContain("@writingwitheason");
    expect(html).not.toMatch(/@@/);
  });

  it("renders a stored YouTube handle with one @ inside the deep-link anchor", async () => {
    const targets: TargetSummary[] = [
      {
        platform: "YOUTUBE",
        username: "@writingwitheason",
        // PUBLISHED + an id → buildPostDeepLink returns a URL, so the row
        // renders the <a> branch instead.
        status: "PUBLISHED",
        platformPostId: "abc123",
      },
    ];
    await sendFailureEmail("creator@test.com", "sp_42", targets);
    const html = enqueuedHtml();
    expect(html).toMatch(/<a [^>]*>@writingwitheason<\/a>/);
    expect(html).not.toMatch(/@@/);
  });
});

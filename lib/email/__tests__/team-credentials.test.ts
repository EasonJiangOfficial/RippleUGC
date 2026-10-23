/**
 * Tests for lib/email/team-credentials.ts — the coaching-account emails.
 *
 * Pins: subject/messageKey shapes, credentials rendering (email + password +
 * login/forgot-password links), HTML escaping (org name AND the password,
 * whose charset includes symbols), brand-vs-community wording, and the
 * THROW-on-failure contract (callers surface delivery failures — these
 * helpers never swallow, unlike lib/brand-invite-email.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const sendEmailNow = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/direct-send", () => ({ sendEmailNow }));

process.env.NEXTAUTH_URL = "https://app.rippleugc.test";

import {
  sendTeamCredentialsEmail,
  sendTeamAddedEmail,
} from "@/lib/email/team-credentials";

function credentialsParams(overrides: Record<string, unknown> = {}) {
  return {
    to: "coach@example.com",
    orgId: "org-1",
    orgName: "Acme",
    orgKind: "BRAND" as const,
    password: "Xy3!kPq9-mW2@vT8#",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  sendEmailNow.mockResolvedValue(undefined);
});

describe("sendTeamCredentialsEmail", () => {
  it("sends with the announced subject and the team-credentials messageKey", async () => {
    await sendTeamCredentialsEmail(credentialsParams());

    expect(sendEmailNow).toHaveBeenCalledTimes(1);
    const args = sendEmailNow.mock.calls[0]![0];
    expect(args.to).toBe("coach@example.com");
    expect(args.subject).toBe(
      "You've been added to Acme's team on RippleUGC",
    );
    expect(args.messageKey).toBe("team-credentials-org-1-coach@example.com");
  });

  it("renders the login email, the password, and the login + forgot-password URLs", async () => {
    await sendTeamCredentialsEmail(credentialsParams());

    const html: string = sendEmailNow.mock.calls[0]![0].html;
    expect(html).toContain("coach@example.com");
    expect(html).toContain("Xy3!kPq9-mW2@vT8#");
    expect(html).toContain("https://app.rippleugc.test/login");
    expect(html).toContain("https://app.rippleugc.test/forgot-password");
    // The change-your-password advisory must be present.
    expect(html.toLowerCase()).toContain("set your own password");
    expect(html).toContain(">Unsubscribe</a>");
    expect(html).toContain("/settings#emails");
  });

  it("escapes the org name against HTML injection", async () => {
    await sendTeamCredentialsEmail(
      credentialsParams({ orgName: "<script>alert('xss')</script>" }),
    );

    const html: string = sendEmailNow.mock.calls[0]![0].html;
    expect(html).not.toContain("<script>alert('xss')</script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("escapes HTML-special characters inside the password", async () => {
    await sendTeamCredentialsEmail(
      credentialsParams({ password: "a<b&c>d\"e'f!1234567890" }),
    );

    const html: string = sendEmailNow.mock.calls[0]![0].html;
    expect(html).not.toContain("a<b&c>d");
    expect(html).toContain("a&lt;b&amp;c&gt;d&quot;e&#39;f!1234567890");
  });

  it("uses community wording for COMMUNITY orgs", async () => {
    await sendTeamCredentialsEmail(
      credentialsParams({ orgKind: "COMMUNITY" as const, orgName: "Creators Club" }),
    );

    const html: string = sendEmailNow.mock.calls[0]![0].html;
    expect(html).toContain("community team");
    expect(html).not.toContain("brand team");
  });

  it("propagates send failures (no swallowing — the caller must surface it)", async () => {
    sendEmailNow.mockRejectedValue(new Error("chain exhausted"));

    await expect(sendTeamCredentialsEmail(credentialsParams())).rejects.toThrow(
      "chain exhausted",
    );
  });
});

describe("sendTeamAddedEmail", () => {
  it("sends the lighter notification with the team-added messageKey and NO credentials", async () => {
    await sendTeamAddedEmail({
      to: "creator@example.com",
      orgId: "org-9",
      orgName: "Acme",
      orgKind: "BRAND",
    });

    const args = sendEmailNow.mock.calls[0]![0];
    expect(args.subject).toBe(
      "You've been added to Acme's team on RippleUGC",
    );
    expect(args.messageKey).toBe("team-added-org-9-creator@example.com");
    expect(args.html).toContain("https://app.rippleugc.test/login");
    expect(args.html.toLowerCase()).toContain("existing account");
    expect(args.html.toLowerCase()).not.toContain("temporary password");
  });

  it("uses community wording for COMMUNITY orgs", async () => {
    await sendTeamAddedEmail({
      to: "creator@example.com",
      orgId: "org-9",
      orgName: "Creators Club",
      orgKind: "COMMUNITY",
    });

    const html: string = sendEmailNow.mock.calls[0]![0].html;
    expect(html).toContain("community team");
    expect(html).toContain("community workspace");
  });

  it("propagates send failures", async () => {
    sendEmailNow.mockRejectedValue(new Error("ses down"));

    await expect(
      sendTeamAddedEmail({
        to: "creator@example.com",
        orgId: "org-9",
        orgName: "Acme",
        orgKind: "BRAND",
      }),
    ).rejects.toThrow("ses down");
  });
});

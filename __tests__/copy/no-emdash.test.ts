/**
 * Copy guard: no em dashes (—, U+2014) or en dashes (–, U+2013) in any email
 * that leaves the product.
 *
 * Builds every exported lib/email/ template with fixture data and scans the
 * rendered SUBJECT + HTML. Scoped to template OUTPUTS on purpose — a static
 * repo grep would flag code comments and docs, which are allowed to keep
 * their dashes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const sendEmailNow = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/direct-send", () => ({ sendEmailNow }));

process.env.NEXTAUTH_URL = "https://app.rippleugc.test";

import {
  buildDigestEmail,
  buildCriticalEmail,
  buildCapacityEmail,
  type HealthAlertRow,
} from "@/lib/email/admin-alerts";
import { buildApprovalDecisionEmail } from "@/lib/email/approval-decision";
import { buildCreatorTrendDigestEmail } from "@/lib/email/creator-trend-digest";
import {
  sendTeamCredentialsEmail,
  sendTeamAddedEmail,
} from "@/lib/email/team-credentials";
import { sendTwoFactorCodeEmail } from "@/lib/email/two-factor";
import type {
  CapacityFinding,
  FindingsSummary,
} from "@/lib/capacity/evaluate";

const DASHES = /[–—]/;

function expectClean(label: string, ...parts: Array<string | undefined>) {
  for (const part of parts) {
    expect(part, `${label} contains an em/en dash`).toBeDefined();
    expect(part!, `${label} contains an em/en dash`).not.toMatch(DASHES);
  }
}

function healthAlert(over: Partial<HealthAlertRow> = {}): HealthAlertRow {
  return {
    id: "alert-1",
    severity: "CRITICAL",
    source: "email-outbox",
    code: "drain-failed",
    message: "Outbox drain failed for replica 2",
    occurrenceCount: 3,
    lastSeenAt: new Date("2026-06-01T00:00:00Z"),
    reopenCount: 0,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  sendEmailNow.mockResolvedValue(undefined);
});

describe("lib/email templates contain no em/en dashes", () => {
  it("system-health digest email (with overflow line)", () => {
    const { subject, html } = buildDigestEmail(
      [healthAlert(), healthAlert({ id: "alert-2", severity: "WARN" })],
      7, // > alerts.length so the "...and N more" overflow line renders
    );
    expectClean("buildDigestEmail", subject, html);
  });

  it("critical alert email", () => {
    const { subject, html } = buildCriticalEmail(healthAlert());
    expectClean("buildCriticalEmail", subject, html);
  });

  it("capacity warning email (incl. unknown-pct placeholder cells)", () => {
    const findings: CapacityFinding[] = [
      {
        id: "resend-monthly",
        label: "Resend monthly sends",
        unit: "count",
        period: "month",
        level: "crit",
        used: 2900,
        limit: 3000,
        pct: 2900 / 3000,
        estimated: false,
        over: false,
        runwayDays: 4,
      },
      {
        id: "supabase-storage",
        label: "Supabase storage",
        unit: "bytes",
        period: "month",
        level: "unknown",
        used: null,
        limit: 1024,
        pct: null, // exercises the "-" placeholder cell
        estimated: true,
        over: false,
        runwayDays: null,
      },
    ];
    const summary: FindingsSummary = {
      crit: 1,
      warn: 0,
      unknown: 1,
      ok: 2,
      unconfigured: 1,
    };
    const { subject, html } = buildCapacityEmail(findings, summary);
    expectClean("buildCapacityEmail", subject, html);
  });

  it("approval decision emails (approved + rejected, manual + automatic)", () => {
    const base = {
      postId: "post-1",
      campaignName: "Summer Launch",
      caption: "Day in the life",
      platforms: ["INSTAGRAM", "TIKTOK"],
      reason: null,
      decidedByName: "Dana",
      automatic: false,
      hasBrand: false,
    } as const;

    for (const content of [
      { ...base, decision: "APPROVED" as const },
      { ...base, decision: "REJECTED" as const, reason: "Logo is cropped" },
      { ...base, decision: "REJECTED" as const, automatic: true },
    ]) {
      const { subject, html } = buildApprovalDecisionEmail(content);
      expectClean(`buildApprovalDecisionEmail(${content.decision})`, subject, html);
    }
  });

  it("creator trend digest email (wins + needs-attention rows)", () => {
    const { subject, html } = buildCreatorTrendDigestEmail({
      orgName: "Acme",
      orgType: "BRAND",
      fired: [
        { creatorName: "Alice", title: "Views surged 80%", alertType: "MOMENTUM_SURGE" },
        { creatorName: "Bob", title: "Engagement fell", alertType: "ENGAGEMENT_DECLINE" },
      ],
    });
    expectClean("buildCreatorTrendDigestEmail", subject, html);
  });

  it("team credentials + team added emails (brand and community)", async () => {
    await sendTeamCredentialsEmail({
      to: "coach@example.com",
      orgId: "org-1",
      orgName: "Acme",
      orgKind: "BRAND",
      password: "Xy3!kPq9",
    });
    await sendTeamAddedEmail({
      to: "coach@example.com",
      orgId: "org-2",
      orgName: "Creators Club",
      orgKind: "COMMUNITY",
    });
    expect(sendEmailNow).toHaveBeenCalledTimes(2);
    for (const call of sendEmailNow.mock.calls) {
      const args = call[0] as { subject: string; html: string };
      expectClean("team emails", args.subject, args.html);
    }
  });

  it("two-factor code email", async () => {
    await sendTwoFactorCodeEmail("user@example.com", "123456", "fd234ea8-3037-42d3-bd92-590c7042c49e");
    const args = sendEmailNow.mock.calls[0][0] as {
      subject: string;
      html: string;
    };
    expectClean("sendTwoFactorCodeEmail", args.subject, args.html);
  });
});

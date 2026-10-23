/**
 * V1 → V2 legacy user communication: the COHORT, the DISMISSAL, and the EMAIL.
 *
 * The rendering half of these tests lives in
 * `__tests__/v1-migration-notice.test.tsx` (jsdom). This file is the pure half:
 * the predicate that defines the cohort, the route that records a dismissal, and
 * the email template.
 *
 * ⚠️ THE COPY-HONESTY TESTS AT THE BOTTOM ARE LOAD-BEARING. They exist to FAIL
 * if someone later sands the trial deck into a cheerful announcement, OR mails
 * a paying legacy subscriber the loss-and-trial deck. Each deck is asserted on
 * RENDERED OUTPUT rather than on the source constant.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

import {
  isMigratedFromV1,
  shouldShowV1MigrationNotice,
  v1MigrationCohort,
  v1MigrationCopyFor,
  v1MigrationCopyStrings,
  V1_MIGRATION_COPY,
  V1_MIGRATION_EMAIL_SWEEP_WHERE,
  V1_MIGRATION_NOTICE_SELECT,
  V1_MIGRATION_PAYER_COPY,
  type V1MigrationNoticeUser,
} from "@/lib/plan/v1-migration-notice";

const MIGRATED = new Date("2026-08-14T10:00:00Z");
const GRANTED = new Date("2026-08-14T10:05:00Z");

function trialUser(
  over: Partial<V1MigrationNoticeUser> = {},
): V1MigrationNoticeUser {
  return {
    migratedFromV1At: MIGRATED,
    v1NoticeDismissedAt: null,
    creatorTrialGrantedAt: GRANTED,
    ...over,
  };
}

function payerUser(
  over: Partial<V1MigrationNoticeUser> = {},
): V1MigrationNoticeUser {
  return {
    migratedFromV1At: MIGRATED,
    v1NoticeDismissedAt: null,
    creatorTrialGrantedAt: null,
    ...over,
  };
}

// ─── (1) THE MARKER IDENTIFIES EXACTLY THE MIGRATED COHORT ─────────────────

describe("V1 migration cohort predicate", () => {
  it("counts a user with migratedFromV1At set as migrated", () => {
    expect(isMigratedFromV1(trialUser())).toBe(true);
    expect(isMigratedFromV1(payerUser())).toBe(true);
  });

  it("counts a user with migratedFromV1At null as NOT migrated", () => {
    expect(
      isMigratedFromV1(trialUser({ migratedFromV1At: null })),
    ).toBe(false);
  });

  it("stays true for a migrated user who already dismissed the notice", () => {
    expect(
      isMigratedFromV1(trialUser({ v1NoticeDismissedAt: new Date() })),
    ).toBe(true);
  });

  it("accepts ISO strings as well as Dates, so client and server agree", () => {
    expect(
      isMigratedFromV1(
        trialUser({ migratedFromV1At: MIGRATED.toISOString() }),
      ),
    ).toBe(true);
  });

  it("shows the notice only for a migrated, non-dismissed user", () => {
    expect(shouldShowV1MigrationNotice(trialUser())).toBe(true);
    expect(shouldShowV1MigrationNotice(payerUser())).toBe(true);
    expect(
      shouldShowV1MigrationNotice(trialUser({ migratedFromV1At: null })),
    ).toBe(false);
    expect(
      shouldShowV1MigrationNotice(
        trialUser({ v1NoticeDismissedAt: new Date("2026-08-15T00:00:00Z") }),
      ),
    ).toBe(false);
  });

  it("splits migrated users by creatorTrialGrantedAt, never by plan", () => {
    expect(v1MigrationCohort(trialUser())).toBe("trial");
    expect(v1MigrationCohort(payerUser())).toBe("payer");
    expect(v1MigrationCohort(trialUser({ migratedFromV1At: null }))).toBeNull();
    const grantedButLooksPaid = trialUser();
    expect(v1MigrationCohort(grantedButLooksPaid)).toBe("trial");
    expect(v1MigrationCopyFor(grantedButLooksPaid)).toBe(V1_MIGRATION_COPY);
    expect(v1MigrationCopyFor(payerUser())).toBe(V1_MIGRATION_PAYER_COPY);
  });

  it("granted then paid → payer deck, even with a leftover grant stamp", () => {
    const laterPayer = trialUser({ stripeSubscriptionId: "sub_after_trial" });
    expect(v1MigrationCohort(laterPayer)).toBe("payer");
    expect(v1MigrationCopyFor(laterPayer)).toBe(V1_MIGRATION_PAYER_COPY);
    expect(v1MigrationCohort(trialUser({ hasPaidSubscription: true }))).toBe(
      "payer",
    );
    expect(v1MigrationCohort(trialUser({ stripeSubscriptionId: "" }))).toBe(
      "trial",
    );
  });

  it("selects the grant timestamp so the banner can tell the cohorts apart", () => {
    expect(V1_MIGRATION_NOTICE_SELECT).toEqual({
      migratedFromV1At: true,
      v1NoticeDismissedAt: true,
      creatorTrialGrantedAt: true,
    });
  });

  it("mails every migrated user: the sweep WHERE does not filter on the grant", () => {
    expect(V1_MIGRATION_EMAIL_SWEEP_WHERE).toEqual({
      migratedFromV1At: { not: null },
    });
    expect(V1_MIGRATION_EMAIL_SWEEP_WHERE).not.toHaveProperty(
      "creatorTrialGrantedAt",
    );
  });
});

// ─── (5a) THE DISMISS ROUTE STAMPS THE COLUMN, SESSION-SCOPED ──────────────

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { update: vi.fn(), findUnique: vi.fn() },
  portfolio: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { PATCH } from "@/app/api/user/profile/route";

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/user/profile", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("PATCH /api/user/profile · V1 notice dismissal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireSession.mockResolvedValue({ userId: "creator-1", error: null });
    mockPrisma.user.update.mockResolvedValue({ id: "creator-1" });
  });

  it("stamps v1NoticeDismissedAt with a server Date for the session user", async () => {
    const before = Date.now();
    const res = await PATCH(patchReq({ v1NoticeDismissed: true }));
    expect(res.status).toBe(200);

    const args = mockPrisma.user.update.mock.calls[0][0];
    // SESSION user only. Never an id off the request body.
    expect(args.where).toEqual({ id: "creator-1" });
    expect(args.data.v1NoticeDismissedAt).toBeInstanceOf(Date);
    expect(args.data.v1NoticeDismissedAt.getTime()).toBeGreaterThanOrEqual(
      before,
    );
  });

  it("ignores an id smuggled in the body and still writes the session user", async () => {
    await PATCH(
      patchReq({ v1NoticeDismissed: true, id: "someone-else" }),
    );
    expect(mockPrisma.user.update.mock.calls[0][0].where).toEqual({
      id: "creator-1",
    });
  });

  it("refuses a client-supplied dismissal timestamp", async () => {
    // The clock is the server's. A client that could pick the time could
    // backdate the audit trail.
    const res = await PATCH(
      patchReq({ v1NoticeDismissedAt: "2020-01-01T00:00:00Z" }),
    );
    expect(res.status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("refuses an un-dismiss (false), which no surface asks for", async () => {
    const res = await PATCH(patchReq({ v1NoticeDismissed: false }));
    expect(res.status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });
});

// ─── (6) THE EMAIL RENDERS FOR THE COHORT AND NOBODY ELSE ──────────────────

const mockEnqueueEmail = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: (...args: unknown[]) => mockEnqueueEmail(...args),
}));

import {
  buildV1MigrationEmail,
  enqueueV1MigrationEmail,
} from "@/lib/email/v1-migration";

describe("V1 migration email", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEnqueueEmail.mockResolvedValue({ outboxId: "ob-1", deduped: false });
  });

  it("renders the trial deck for a granted migrated user", () => {
    const built = buildV1MigrationEmail(trialUser());
    expect(built).not.toBeNull();
    expect(built!.subject).toBe(V1_MIGRATION_COPY.subject);
    expect(built!.html).toContain(V1_MIGRATION_COPY.heading);
  });

  it("renders the payer deck for a migrated user who was never granted a trial", () => {
    const built = buildV1MigrationEmail(payerUser());
    expect(built).not.toBeNull();
    expect(built!.subject).toBe(V1_MIGRATION_PAYER_COPY.subject);
    expect(built!.html).toContain(V1_MIGRATION_PAYER_COPY.intro);
  });

  it("renders the payer deck for a granted user who later subscribed", () => {
    const built = buildV1MigrationEmail(
      trialUser({ stripeSubscriptionId: "sub_after_trial" }),
    );
    expect(built).not.toBeNull();
    expect(built!.subject).toBe(V1_MIGRATION_PAYER_COPY.subject);
    expect(built!.html).toContain(V1_MIGRATION_PAYER_COPY.intro);
    expect(built!.html).not.toContain("A 7 day trial");
  });

  it("renders NOTHING for a non-legacy user", () => {
    expect(
      buildV1MigrationEmail(trialUser({ migratedFromV1At: null })),
    ).toBeNull();
  });

  it("still renders for a migrated user who dismissed the in-app notice", () => {
    expect(
      buildV1MigrationEmail(trialUser({ v1NoticeDismissedAt: new Date() })),
    ).not.toBeNull();
    expect(
      buildV1MigrationEmail(payerUser({ v1NoticeDismissedAt: new Date() })),
    ).not.toBeNull();
  });

  it("does NOT invoke the send path for a non-legacy user", async () => {
    const queued = await enqueueV1MigrationEmail({
      id: "u-native",
      email: "native@example.com",
      ...trialUser({ migratedFromV1At: null }),
    });
    expect(queued).toBeNull();
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });

  it("queues exactly one message per migrated user, keyed for dedupe", async () => {
    const queued = await enqueueV1MigrationEmail({
      id: "u-legacy",
      email: "legacy@example.com",
      ...payerUser(),
    });
    expect(queued).toEqual({ outboxId: "ob-1", deduped: false });
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
    const arg = mockEnqueueEmail.mock.calls[0][0];
    expect(arg.messageKey).toBe("v1-migration:u-legacy");
    expect(arg.to).toBe("legacy@example.com");
    expect(arg.subject).toBe(V1_MIGRATION_PAYER_COPY.subject);
  });
});

// ─── (7) COPY HONESTY — THE LOSSES ARE NAMED, NOT ONLY THE GAINS ───────────

describe("V1 migration email copy honesty · trial cohort", () => {
  const html = buildV1MigrationEmail(trialUser())!.html;

  it("names the remaining true loss in the rendered email", () => {
    expect(html).toContain("What you lost");
    // 2026-10-23 (owner: "Just offer editing services for Pro and Max."): the
    // one loss is editing. Credits are not named at all.
    expect(html).toContain("Editing is now Pro and Max only.");
    expect(html).not.toContain("Credits are now Pro and Max only.");
  });

  it("does not claim editing or refreshes are gone", () => {
    expect(html).not.toContain(
      "The editing tools you had are no longer part of your plan.",
    );
    expect(html).not.toContain("Refreshes are gone.");
  });

  it("still names the gains, so it is honest rather than merely bleak", () => {
    expect(html).toContain("What you keep");
    expect(html).toContain("Your account, your UGC deals and your posts.");
  });

  it("frames the trial as the 7 day trial (owner 2026-10-21: \"Trial: 7 days, unchanged\")", () => {
    expect(html).toContain("What you have now");
    expect(html).toContain("A 7 day trial");
  });

  it("puts the losses BEFORE the gains, because the order is the honesty", () => {
    expect(html.indexOf("What you lost")).toBeGreaterThan(-1);
    expect(html.indexOf("What you lost")).toBeLessThan(
      html.indexOf("What you keep"),
    );
  });

  it("quotes only the tiers on sale, at the prices /pricing shows (one price source)", async () => {
    const { PRICING, SOLD_TIERS, TIER_SHORT_NAME } = await import("@/lib/pricing-display");
    const { V1_MIGRATION_PLANS } = await import("@/lib/plan/v1-migration-notice");
    expect(V1_MIGRATION_PLANS.map((p) => p.name)).toEqual(SOLD_TIERS.map((t) => TIER_SHORT_NAME[t]));
    expect(V1_MIGRATION_PLANS.map((p) => [p.monthly, p.yearly])).toEqual(
      SOLD_TIERS.map((t) => [`$${PRICING[t].monthly} per month`, `$${PRICING[t].yearlyTotal} per year`]),
    );
  });

  it("quotes every sold plan price exactly once, with both terms, and no credits footnote", async () => {
    const { PRICING, SOLD_TIERS, TIER_SHORT_NAME } = await import("@/lib/pricing-display");
    for (const t of SOLD_TIERS) {
      const line = `${TIER_SHORT_NAME[t]}: $${PRICING[t].monthly} per month, or $${PRICING[t].yearlyTotal} per year.`;
      expect(html.split(line).length - 1, line).toBe(1);
    }
    // Lite is quoted exactly when it is a sold tier (it returns through SOLD_TIERS).
    expect(html.includes("Lite:")).toBe((SOLD_TIERS as readonly string[]).includes("lite"));
    expect(html).not.toContain("Credits come with Pro and Max only.");
    expect(html).toContain("You can change or cancel your plan any time.");
  });
});

describe("V1 migration email copy honesty · payer cohort", () => {
  const html = buildV1MigrationEmail(payerUser())!.html;

  it("is a reassurance, not a loss notice", () => {
    expect(html).toContain("Your subscription and your price are unchanged.");
    expect(html).toContain("Nothing about your plan moved.");
    expect(html).toContain("Your paid subscription, at the price you already pay.");
    expect(html).toContain("What changed around you");
  });

  it("does not render the trial or loss deck", () => {
    expect(html).not.toContain("What you lost");
    expect(html).not.toContain("What you have now");
    expect(html).not.toContain("A 7 day trial");
    expect(html).not.toContain("Your account, your UGC deals and your posts.");
    expect(html).not.toContain("some things are gone");
    expect(html).not.toContain("Refreshes are gone.");
    expect(html).not.toContain(
      "The editing tools you had are no longer part of your plan.",
    );
  });

  it("says editors come on Pro and Max, with no credits line", () => {
    expect(html).toContain("New tools, and Ripple editors on Pro and Max.");
    expect(html).not.toMatch(/credits/i);
  });

  it("still quotes the plan lineup if they ever want to move", async () => {
    const { PRICING, SOLD_TIERS, TIER_SHORT_NAME } = await import("@/lib/pricing-display");
    for (const t of SOLD_TIERS) {
      expect(html).toContain(
        `${TIER_SHORT_NAME[t]}: $${PRICING[t].monthly} per month, or $${PRICING[t].yearlyTotal} per year.`,
      );
    }
    expect(html).toContain(
      "These are the plans if you ever want to move. Your current plan and price stay as they are.",
    );
  });
});

describe("V1 migration copy decks use no dashes", () => {
  it("uses no em dashes or en dashes in either deck", () => {
    const everyString = [
      ...v1MigrationCopyStrings(V1_MIGRATION_COPY),
      ...v1MigrationCopyStrings(V1_MIGRATION_PAYER_COPY),
    ].join(" ");
    expect(everyString).not.toMatch(/[–—]/);
  });
});

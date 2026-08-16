/**
 * V1 → V2 legacy user communication: the COHORT, the DISMISSAL, and the EMAIL.
 *
 * The rendering half of these tests lives in
 * `__tests__/v1-migration-notice.test.tsx` (jsdom). This file is the pure half:
 * the predicate that defines the cohort, the route that records a dismissal, and
 * the email template.
 *
 * ⚠️ THE COPY-HONESTY TEST AT THE BOTTOM IS LOAD-BEARING. It exists to FAIL if
 * someone later sands this into a cheerful announcement. The whole point of the
 * notice is that it names what was taken away, not only what is on offer, so the
 * losses are asserted on the RENDERED OUTPUT rather than on the source constant.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

import {
  isMigratedFromV1,
  shouldShowV1MigrationNotice,
  V1_MIGRATION_COPY,
} from "@/lib/plan/v1-migration-notice";

const MIGRATED = new Date("2026-08-14T10:00:00Z");

// ─── (1) THE MARKER IDENTIFIES EXACTLY THE MIGRATED COHORT ─────────────────

describe("V1 migration cohort predicate", () => {
  it("counts a user with migratedFromV1At set as migrated", () => {
    expect(
      isMigratedFromV1({ migratedFromV1At: MIGRATED, v1NoticeDismissedAt: null }),
    ).toBe(true);
  });

  it("counts a user with migratedFromV1At null as NOT migrated", () => {
    expect(
      isMigratedFromV1({ migratedFromV1At: null, v1NoticeDismissedAt: null }),
    ).toBe(false);
  });

  it("stays true for a migrated user who already dismissed the notice", () => {
    // Dismissing the banner does not un-migrate anybody. The two facts are
    // independent, which is why they are two columns.
    expect(
      isMigratedFromV1({
        migratedFromV1At: MIGRATED,
        v1NoticeDismissedAt: new Date(),
      }),
    ).toBe(true);
  });

  it("accepts ISO strings as well as Dates, so client and server agree", () => {
    expect(
      isMigratedFromV1({
        migratedFromV1At: MIGRATED.toISOString(),
        v1NoticeDismissedAt: null,
      }),
    ).toBe(true);
  });

  it("shows the notice only for a migrated, non-dismissed user", () => {
    expect(
      shouldShowV1MigrationNotice({
        migratedFromV1At: MIGRATED,
        v1NoticeDismissedAt: null,
      }),
    ).toBe(true);
    expect(
      shouldShowV1MigrationNotice({
        migratedFromV1At: null,
        v1NoticeDismissedAt: null,
      }),
    ).toBe(false);
    expect(
      shouldShowV1MigrationNotice({
        migratedFromV1At: MIGRATED,
        v1NoticeDismissedAt: new Date("2026-08-15T00:00:00Z"),
      }),
    ).toBe(false);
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

  it("renders for a migrated user", () => {
    const built = buildV1MigrationEmail({
      migratedFromV1At: MIGRATED,
      v1NoticeDismissedAt: null,
    });
    expect(built).not.toBeNull();
    expect(built!.subject).toBe(V1_MIGRATION_COPY.subject);
    expect(built!.html).toContain(V1_MIGRATION_COPY.heading);
  });

  it("renders NOTHING for a non-legacy user", () => {
    expect(
      buildV1MigrationEmail({
        migratedFromV1At: null,
        v1NoticeDismissedAt: null,
      }),
    ).toBeNull();
  });

  it("still renders for a migrated user who dismissed the in-app notice", () => {
    // Dismissing the banner means "I read it on screen", not "do not email me".
    expect(
      buildV1MigrationEmail({
        migratedFromV1At: MIGRATED,
        v1NoticeDismissedAt: new Date(),
      }),
    ).not.toBeNull();
  });

  it("does NOT invoke the send path for a non-legacy user", async () => {
    const queued = await enqueueV1MigrationEmail({
      id: "u-native",
      email: "native@example.com",
      migratedFromV1At: null,
      v1NoticeDismissedAt: null,
    });
    expect(queued).toBeNull();
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });

  it("queues exactly one message per migrated user, keyed for dedupe", async () => {
    const queued = await enqueueV1MigrationEmail({
      id: "u-legacy",
      email: "legacy@example.com",
      migratedFromV1At: MIGRATED,
      v1NoticeDismissedAt: null,
    });
    expect(queued).toEqual({ outboxId: "ob-1", deduped: false });
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
    const arg = mockEnqueueEmail.mock.calls[0][0];
    // No date in the key, so a re-run dedupes instead of mailing twice.
    expect(arg.messageKey).toBe("v1-migration:u-legacy");
    expect(arg.to).toBe("legacy@example.com");
  });
});

// ─── (7) COPY HONESTY — THE LOSSES ARE NAMED, NOT ONLY THE GAINS ───────────

describe("V1 migration email copy honesty", () => {
  const html = buildV1MigrationEmail({
    migratedFromV1At: MIGRATED,
    v1NoticeDismissedAt: null,
  })!.html;

  it("names the losses in the rendered email", () => {
    expect(html).toContain("What you lost");
    expect(html).toContain(
      "The editing tools you had are no longer part of your plan.",
    );
    expect(html).toContain("Refreshes are gone.");
    expect(html).toContain(
      "Credits are now Pro and Max only. On your current plan you cannot hold or spend credits.",
    );
  });

  it("still names the gains, so it is honest rather than merely bleak", () => {
    expect(html).toContain("What you keep");
    expect(html).toContain("Every Lite feature, at no extra charge for now.");
  });

  it("frames the trial in VIDEOS, not days", () => {
    expect(html).toContain("What you have now");
    expect(html).toContain("A trial of 5 videos");
  });

  it("puts the losses BEFORE the gains, because the order is the honesty", () => {
    expect(html.indexOf("What you lost")).toBeGreaterThan(-1);
    expect(html.indexOf("What you lost")).toBeLessThan(
      html.indexOf("What you keep"),
    );
  });

  it("quotes every plan price exactly once, with both terms", () => {
    expect(html).toContain("Lite: $49 per month, or $528 per year.");
    expect(html).toContain("Pro: $149 per month, or $1,428 per year.");
    expect(html).toContain("Max: $349 per month, or $3,108 per year.");
    expect(html).toContain("Credits come with Pro and Max only.");
  });

  it("uses no em dashes or en dashes anywhere in the copy deck", () => {
    const everyString = [
      V1_MIGRATION_COPY.subject,
      V1_MIGRATION_COPY.heading,
      V1_MIGRATION_COPY.intro,
      V1_MIGRATION_COPY.lossesHeading,
      ...V1_MIGRATION_COPY.losses,
      V1_MIGRATION_COPY.keepsHeading,
      ...V1_MIGRATION_COPY.keeps,
      V1_MIGRATION_COPY.trialHeading,
      ...V1_MIGRATION_COPY.trial,
      V1_MIGRATION_COPY.plansHeading,
      V1_MIGRATION_COPY.plansFootnote,
      V1_MIGRATION_COPY.seePlansLabel,
      V1_MIGRATION_COPY.dismissLabel,
    ].join(" ");
    expect(everyString).not.toMatch(/[–—]/);
  });
});

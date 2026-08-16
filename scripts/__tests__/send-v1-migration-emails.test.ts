/**
 * Pure + mocked-prisma tests for the V1 migration email sweep.
 * The decks themselves live in lib/plan/v1-migration-notice.ts and are
 * asserted on rendered output in __tests__/v1-migration-comms.test.ts.
 * This file is about WHO is mailed WHICH notice.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  V1_MIGRATION_COPY,
  V1_MIGRATION_PAYER_COPY,
} from "@/lib/plan/v1-migration-notice";

const MIGRATED = new Date("2026-08-14T10:00:00Z");
const GRANTED = new Date("2026-08-14T10:05:00Z");

const mockFindMany = vi.hoisted(() => vi.fn());
const mockEnqueue = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findMany: (...args: unknown[]) => mockFindMany(...args) },
    $disconnect: vi.fn(),
  },
}));

vi.mock("@/lib/email/v1-migration", () => ({
  enqueueV1MigrationEmail: (...args: unknown[]) => mockEnqueue(...args),
}));

import {
  sweepV1MigrationEmails,
  v1MigrationSweepNotice,
} from "../send-v1-migration-emails";

describe("v1MigrationSweepNotice — who gets which notice", () => {
  it("gives the trial deck to a migrated granted row", () => {
    expect(
      v1MigrationSweepNotice({
        migratedFromV1At: MIGRATED,
        v1NoticeDismissedAt: null,
        creatorTrialGrantedAt: GRANTED,
      }),
    ).toEqual({
      cohort: "trial",
      subject: V1_MIGRATION_COPY.subject,
    });
  });

  it("gives the payer deck to a migrated ungranted row", () => {
    expect(
      v1MigrationSweepNotice({
        migratedFromV1At: MIGRATED,
        v1NoticeDismissedAt: null,
        creatorTrialGrantedAt: null,
      }),
    ).toEqual({
      cohort: "payer",
      subject: V1_MIGRATION_PAYER_COPY.subject,
    });
  });

  it("gives the payer deck to a granted row that later subscribed", () => {
    expect(
      v1MigrationSweepNotice({
        migratedFromV1At: MIGRATED,
        v1NoticeDismissedAt: null,
        creatorTrialGrantedAt: GRANTED,
        stripeSubscriptionId: "sub_after_trial",
      }),
    ).toEqual({
      cohort: "payer",
      subject: V1_MIGRATION_PAYER_COPY.subject,
    });
  });

  it("gives nothing to a native V2 row", () => {
    expect(
      v1MigrationSweepNotice({
        migratedFromV1At: null,
        v1NoticeDismissedAt: null,
        creatorTrialGrantedAt: GRANTED,
      }),
    ).toBeNull();
  });
});

describe("sweepV1MigrationEmails — both cohorts, the right notice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEnqueue.mockResolvedValue({ outboxId: "ob-1", deduped: false });
  });

  it("dry-run counts trial and payer separately and writes nothing", async () => {
    mockFindMany.mockResolvedValue([
      {
        id: "t1",
        email: "trial@example.com",
        migratedFromV1At: MIGRATED,
        v1NoticeDismissedAt: null,
        creatorTrialGrantedAt: GRANTED,
      },
      {
        id: "p1",
        email: "payer@example.com",
        migratedFromV1At: MIGRATED,
        v1NoticeDismissedAt: null,
        creatorTrialGrantedAt: null,
      },
      {
        id: "no-mail",
        email: null,
        migratedFromV1At: MIGRATED,
        v1NoticeDismissedAt: null,
        creatorTrialGrantedAt: GRANTED,
      },
    ]);

    const result = await sweepV1MigrationEmails(false);

    expect(result).toEqual({
      candidates: 3,
      mailable: 2,
      trial: 1,
      payer: 1,
      missingEmail: 1,
      enqueued: 0,
      deduped: 0,
    });
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it("send passes creatorTrialGrantedAt through so each row gets its deck", async () => {
    mockFindMany.mockResolvedValue([
      {
        id: "t1",
        email: "trial@example.com",
        migratedFromV1At: MIGRATED,
        v1NoticeDismissedAt: null,
        creatorTrialGrantedAt: GRANTED,
      },
      {
        id: "p1",
        email: "payer@example.com",
        migratedFromV1At: MIGRATED,
        v1NoticeDismissedAt: null,
        creatorTrialGrantedAt: null,
      },
    ]);

    const result = await sweepV1MigrationEmails(true);

    expect(result.enqueued).toBe(2);
    expect(result.trial).toBe(1);
    expect(result.payer).toBe(1);
    expect(mockEnqueue).toHaveBeenCalledTimes(2);
    expect(mockEnqueue.mock.calls[0][0].creatorTrialGrantedAt).toEqual(GRANTED);
    expect(mockEnqueue.mock.calls[1][0].creatorTrialGrantedAt).toBeNull();
  });

  it("send passes stripeSubscriptionId so a later-payer gets the payer deck", async () => {
    mockFindMany.mockResolvedValue([
      {
        id: "later",
        email: "later@example.com",
        migratedFromV1At: MIGRATED,
        v1NoticeDismissedAt: null,
        creatorTrialGrantedAt: GRANTED,
        stripeSubscriptionId: "sub_after_trial",
      },
    ]);

    const result = await sweepV1MigrationEmails(true);

    expect(result.trial).toBe(0);
    expect(result.payer).toBe(1);
    expect(mockEnqueue.mock.calls[0][0].stripeSubscriptionId).toBe(
      "sub_after_trial",
    );
  });
});

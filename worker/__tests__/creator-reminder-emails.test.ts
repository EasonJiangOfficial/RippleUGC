import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock, enqueueEmailMock } = vi.hoisted(() => ({
  prismaMock: {
    creatorReminder: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
  },
  enqueueEmailMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/email/outbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email/outbox")>()),
  enqueueEmail: enqueueEmailMock,
}));

import { runCreatorReminderEmails } from "@/worker/creator-reminder-emails";

const NOW = new Date("2026-08-16T14:00:00.000Z");
const TODAY = "2026-08-16";

function reminder(overrides: Record<string, unknown> = {}) {
  return {
    id: "r-brand",
    dueOn: TODAY,
    body: "check in about the missed call",
    doneAt: null,
    membership: {
      brandId: "org-brand",
      creatorId: "creator-1",
      creator: { email: "mia@x.com", name: "Mia" },
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  enqueueEmailMock.mockResolvedValue({ outboxId: "o1", deduped: false });
  prismaMock.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
    if (where.id === "org-brand") {
      return {
        id: "org-brand",
        email: "owner@brand.com",
        name: "Pat",
        brandName: "Acme",
        orgType: "BRAND",
      };
    }
    return {
      id: "org-comm",
      email: "lead@comm.com",
      name: "Lee",
      brandName: "Cohort",
      orgType: "COMMUNITY",
    };
  });
  prismaMock.brandTeamMember.findMany.mockImplementation(
    async ({ where }: { where: { brandId: string } }) => {
      if (where.brandId === "org-brand") {
        return [
          { userId: "mgr-1", user: { email: "sam@brand.com", name: "Sam" } },
          { userId: "creator-1", user: { email: "mia@x.com", name: "Mia" } },
        ];
      }
      return [{ userId: "mgr-2", user: { email: "alex@comm.com", name: "Alex" } }];
    },
  );
});

const keys = () => enqueueEmailMock.mock.calls.map((c) => c[0].messageKey as string);
const tos = () => enqueueEmailMock.mock.calls.map((c) => c[0].to as string);

describe("runCreatorReminderEmails", () => {
  it("emails the brand team on the due date, never the creator", async () => {
    prismaMock.creatorReminder.findMany.mockResolvedValue([reminder()]);
    const summary = await runCreatorReminderEmails(NOW);
    expect(summary.teamEmails).toBe(2);
    expect(tos().sort()).toEqual(["owner@brand.com", "sam@brand.com"]);
    expect(tos()).not.toContain("mia@x.com");
    expect(keys()).toEqual([
      "creator-reminder:r-brand:2026-08-16:owner@brand.com",
      "creator-reminder:r-brand:2026-08-16:sam@brand.com",
    ]);
    expect(enqueueEmailMock.mock.calls[0][0].html).toContain("/brand/creators/creator-1");
  });

  it("emails the community team on the community path", async () => {
    prismaMock.creatorReminder.findMany.mockResolvedValue([
      reminder({
        id: "r-comm",
        membership: {
          brandId: "org-comm",
          creatorId: "creator-2",
          creator: { email: "mo@x.com", name: "Mo" },
        },
      }),
    ]);
    const summary = await runCreatorReminderEmails(NOW);
    expect(summary.teamEmails).toBe(2);
    expect(tos().sort()).toEqual(["alex@comm.com", "lead@comm.com"]);
    expect(enqueueEmailMock.mock.calls[0][0].html).toContain("/community/creators/creator-2");
  });

  it("skips reminders that are not due today", async () => {
    prismaMock.creatorReminder.findMany.mockResolvedValue([
      reminder({ dueOn: "2026-08-15" }),
    ]);
    const summary = await runCreatorReminderEmails(NOW);
    expect(summary.teamEmails).toBe(0);
    expect(enqueueEmailMock).not.toHaveBeenCalled();
  });

  it("skips completed reminders even if they are due today", async () => {
    prismaMock.creatorReminder.findMany.mockResolvedValue([
      reminder({ doneAt: new Date("2026-08-16T10:00:00.000Z") }),
    ]);
    const summary = await runCreatorReminderEmails(NOW);
    expect(summary.teamEmails).toBe(0);
    expect(enqueueEmailMock).not.toHaveBeenCalled();
  });

  it("does not count a deduped outbox row — same reminder+date+recipient is once", async () => {
    enqueueEmailMock.mockResolvedValue({ outboxId: "o1", deduped: true });
    prismaMock.creatorReminder.findMany.mockResolvedValue([reminder()]);
    const summary = await runCreatorReminderEmails(NOW);
    expect(enqueueEmailMock).toHaveBeenCalled();
    expect(summary.teamEmails).toBe(0);
  });

  it("re-run with a fresh send still uses the date-suffixed key (idempotent gate)", async () => {
    prismaMock.creatorReminder.findMany.mockResolvedValue([reminder()]);
    await runCreatorReminderEmails(NOW);
    await runCreatorReminderEmails(NOW);
    const ownerKeys = keys().filter((k) => k.endsWith(":owner@brand.com"));
    expect(ownerKeys).toEqual([
      "creator-reminder:r-brand:2026-08-16:owner@brand.com",
      "creator-reminder:r-brand:2026-08-16:owner@brand.com",
    ]);
  });
});

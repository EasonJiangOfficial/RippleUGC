/**
 * Integration test: admin-alert senders through the REAL enqueueEmail against a
 * fake in-memory EmailOutbox that enforces the messageKey unique constraint.
 *
 * Proves the end-to-end dedupe guarantee the feature relies on:
 *   - the same digest window enqueued twice → exactly one row per recipient,
 *     the second call returns deduped:true and creates nothing new.
 *   - multi-recipient → N distinct rows (one per recipient suffix).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { recipientsMock } = vi.hoisted(() => ({ recipientsMock: vi.fn() }));
vi.mock("@/lib/admin-recipients", () => ({ adminRecipients: recipientsMock }));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: vi.fn(),
  }),
);

// In-memory EmailOutbox keyed by messageKey to enforce the unique constraint.
const store = new Map<string, { id: string; messageKey: string }>();
let seq = 0;

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: { emailOutbox: { findUnique: vi.fn(), create: vi.fn() } },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { sendHealthAlertDigest, type HealthAlertRow } from "../admin-alerts";

function wireStore() {
  prismaMock.emailOutbox.findUnique.mockImplementation(
    async ({ where }: { where: { messageKey: string } }) => {
      const row = store.get(where.messageKey);
      return row ? { id: row.id } : null;
    },
  );
  prismaMock.emailOutbox.create.mockImplementation(
    async ({ data }: { data: { messageKey: string } }) => {
      if (store.has(data.messageKey)) {
        // Simulate the unique-constraint violation path.
        throw new Error("Unique constraint failed on messageKey");
      }
      const id = `outbox-${++seq}`;
      store.set(data.messageKey, { id, messageKey: data.messageKey });
      return { id };
    },
  );
}

function alert(): HealthAlertRow {
  return {
    id: "a1",
    severity: "ERROR",
    source: "worker/x",
    code: "C",
    message: "m",
    occurrenceCount: 1,
    lastSeenAt: new Date("2026-06-08T14:30:00Z"),
    reopenCount: 0,
  };
}

beforeEach(() => {
  store.clear();
  seq = 0;
  prismaMock.emailOutbox.findUnique.mockReset();
  prismaMock.emailOutbox.create.mockReset();
  wireStore();
  recipientsMock.mockReset().mockResolvedValue(["a@x.com"]);
});

describe("digest dedupe through real enqueueEmail", () => {
  it("same window enqueued twice → one row, second deduped", async () => {
    const first = await sendHealthAlertDigest([alert()], "2026-06-08-1430");
    const second = await sendHealthAlertDigest([alert()], "2026-06-08-1430");

    expect(first[0].deduped).toBe(false);
    expect(second[0].deduped).toBe(true);
    expect(store.size).toBe(1); // exactly one EmailOutbox row
    expect(prismaMock.emailOutbox.create).toHaveBeenCalledTimes(1);
  });

  it("different windows → two distinct rows", async () => {
    await sendHealthAlertDigest([alert()], "2026-06-08-1430");
    await sendHealthAlertDigest([alert()], "2026-06-08-1440");
    expect(store.size).toBe(2);
  });

  it("multi-recipient → N distinct rows (per-recipient suffix)", async () => {
    recipientsMock.mockResolvedValue(["a@x.com", "b@x.com", "c@x.com"]);
    const res = await sendHealthAlertDigest([alert()], "2026-06-08-1430");
    expect(res).toHaveLength(3);
    expect(store.size).toBe(3);
    expect([...store.keys()]).toEqual([
      "health-digest:2026-06-08-1430:a@x.com",
      "health-digest:2026-06-08-1430:b@x.com",
      "health-digest:2026-06-08-1430:c@x.com",
    ]);
  });
});

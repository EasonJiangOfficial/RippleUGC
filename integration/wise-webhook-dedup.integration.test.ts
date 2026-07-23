// FIRST import: bind the test DB URL before any @/lib import constructs prisma.
import "./wise-env";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { makeTestPrisma, truncate } from "./db";
import { createBrandUser, createCampaign } from "./fixtures";
import { createCreatorUser, createWisePayment } from "./wise-fixtures";
import { handleWiseWebhookEvent } from "@/lib/payout/wise-webhook";

/**
 * Wise wave-1 integration test — WEBHOOK DELIVERY-ID DEDUP under concurrency (real Postgres).
 *
 * Spec §7.4 (wise-webhook-concurrency: "same/different delivery ids") + E1 hardening:
 * the delivery-ID dedup lives INSIDE a Serializable transaction on
 * `PaymentTransaction.webhookEvents`, so a delivery raced from two connections is
 * recorded EXACTLY ONCE and a redelivery is a no-op. A single-connection unit mock can't
 * reproduce the Serializable serialization that makes the concurrent case safe. This runs
 * the REAL `handleWiseWebhookEvent` against real Postgres.
 *
 * A benign `processing` state (→ Payment SENT) is used so the dedup is exercised with ZERO
 * notification/alert side effects — the invariant under test is "records once", nothing else.
 */

const db = makeTestPrisma();
const TABLES = ["PaymentTransaction", "Payment", "Campaign", "User"] as const;

/** A `transfers#state-change` event. The literal `event_type` matches the handler's case. */
function stateChange(transferId: number, state: string) {
  return {
    event_type: "transfers#state-change" as const,
    data: { resource: { id: transferId }, current_state: state },
  };
}

/** The webhookEvents JSON array, defensively normalised to typed records. */
async function webhookEvents(
  paymentId: string,
): Promise<Array<{ deliveryId?: string; state?: string }>> {
  const txn = await db.paymentTransaction.findUnique({
    where: { paymentId },
    select: { webhookEvents: true },
  });
  const raw = txn?.webhookEvents;
  return Array.isArray(raw)
    ? (raw as Array<{ deliveryId?: string; state?: string }>)
    : [];
}

const countDelivery = (
  events: Array<{ deliveryId?: string }>,
  id: string,
): number => events.filter((e) => e?.deliveryId === id).length;

describe("wise webhook delivery-id dedup (real Postgres)", () => {
  let brandId = "";
  let creatorId = "";
  let campaignId = "";

  beforeAll(async () => {
    await truncate(db, TABLES);
  });

  afterAll(async () => {
    await truncate(db, TABLES);
    await db.$disconnect();
  });

  beforeEach(async () => {
    await truncate(db, TABLES);
    brandId = (await createBrandUser(db)).id;
    creatorId = (await createCreatorUser(db)).id;
    campaignId = (await createCampaign(db, brandId)).id;
  });

  it("same delivery id RACED from two clients is recorded exactly once, status transitions once", async () => {
    const transferId = 770001;
    const payment = await createWisePayment(db, {
      brandId,
      creatorId,
      campaignId,
      providerPayoutId: String(transferId),
      status: "PENDING",
      withTransaction: true, // pre-seed an empty PaymentTransaction
    });

    const evt = stateChange(transferId, "processing"); // → SENT, no notifications
    const settled = await Promise.allSettled([
      handleWiseWebhookEvent(evt, { deliveryId: "dup-1" }),
      handleWiseWebhookEvent(evt, { deliveryId: "dup-1" }),
    ]);

    // Under Serializable, exactly one racer commits; the other either dedups (no-op) or
    // aborts with a serialization conflict — but the durable end-state is what matters.
    expect(settled.some((s) => s.status === "fulfilled")).toBe(true);

    const events = await webhookEvents(payment.id);
    expect(countDelivery(events, "dup-1")).toBe(1);

    const row = await db.payment.findUniqueOrThrow({
      where: { id: payment.id },
      select: { status: true },
    });
    expect(row.status).toBe("SENT");
  });

  it("a redelivery of the same delivery id is a deduped no-op (still recorded once)", async () => {
    const transferId = 770002;
    const payment = await createWisePayment(db, {
      brandId,
      creatorId,
      campaignId,
      providerPayoutId: String(transferId),
      status: "PENDING",
      withTransaction: true,
    });
    const evt = stateChange(transferId, "processing");

    await handleWiseWebhookEvent(evt, { deliveryId: "once" });
    // Redelivery — must NOT throw and must NOT append a second record.
    await expect(
      handleWiseWebhookEvent(evt, { deliveryId: "once" }),
    ).resolves.toBeUndefined();

    const events = await webhookEvents(payment.id);
    expect(countDelivery(events, "once")).toBe(1);
    expect(events.length).toBe(1);
  });

  it("DIFFERENT delivery ids are each recorded once (dedup is keyed on delivery id, not blanket-suppressed)", async () => {
    const transferId = 770003;
    const payment = await createWisePayment(db, {
      brandId,
      creatorId,
      campaignId,
      providerPayoutId: String(transferId),
      status: "PENDING",
      withTransaction: true,
    });

    await handleWiseWebhookEvent(stateChange(transferId, "processing"), {
      deliveryId: "d1",
    });
    // A second, DIFFERENT delivery id — even though the status transition is now a
    // no-op (already SENT), the distinct delivery is still recorded.
    await handleWiseWebhookEvent(stateChange(transferId, "funds_converted"), {
      deliveryId: "d2",
    });

    const events = await webhookEvents(payment.id);
    expect(countDelivery(events, "d1")).toBe(1);
    expect(countDelivery(events, "d2")).toBe(1);
    expect(events.length).toBe(2);
  });
});

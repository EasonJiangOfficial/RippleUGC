import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
const mocks = vi.hoisted(() => ({ user: vi.fn(), enqueue: vi.fn(), retrieve: vi.fn(), list: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { user: { findUnique: mocks.user } } }));
vi.mock("../outbox", () => ({ enqueueEmail: mocks.enqueue }));
vi.mock("@/lib/stripe", () => ({ getStripe: () => ({ subscriptions: { retrieve: mocks.retrieve, list: mocks.list } }) }));
import { enqueueLegacyResubscribeNotice, legacyMigrationEnded, legacyResubscribeDirectEligibility, legacyResubscribeStillEligible, renderLegacyResubscribeEmail } from "../legacy-paid-migration";
import { LEGACY_MIGRATION_KEY, LEGACY_MIGRATION_END_KEY, LEGACY_PAID_MIGRATION } from "@/lib/stripe/legacy-paid-migration";
function canceled() { return { id: "sub_old", customer: "cus_old", status: "canceled", ended_at: 2000, metadata: { [LEGACY_MIGRATION_KEY]: LEGACY_PAID_MIGRATION, [LEGACY_MIGRATION_END_KEY]: "2000" } } as unknown as Stripe.Subscription; }
beforeEach(() => { vi.resetAllMocks(); mocks.user.mockResolvedValue({ id: "user1", email: "payer@example.test", plan: "FREE", stripeSubscriptionId: null, stripeCustomerId: "cus_old" }); mocks.retrieve.mockResolvedValue(canceled()); mocks.list.mockResolvedValue({ data: [canceled()], has_more: false }); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("legacy resubscribe notice", () => {
 it("only accepts migration-marked exact paid-end cancellations", () => {
  expect(legacyMigrationEnded(canceled(), 2000000)).toBe(2000);
  expect(legacyMigrationEnded(canceled(), 1999999)).toBeNull();
  expect(legacyMigrationEnded({ ...canceled(), ended_at: 1500 })).toBeNull();
  expect(legacyMigrationEnded({ ...canceled(), metadata: {} })).toBeNull();
 });
 it("keeps durable old-subscription identity after DB deactivation and retries same key", async () => {
  await enqueueLegacyResubscribeNotice(canceled()); await enqueueLegacyResubscribeNotice(canceled());
  expect(mocks.enqueue).toHaveBeenCalledTimes(2);
  expect(mocks.enqueue.mock.calls.map(c => c[0].messageKey)).toEqual(["legacy-resubscribe:user1:sub_old:2000", "legacy-resubscribe:user1:sub_old:2000"]);
 });
 it("does not mail generic cancellations", async () => { await enqueueLegacyResubscribeNotice({ ...canceled(), metadata: {} }); expect(mocks.enqueue).not.toHaveBeenCalled(); });
 it("does not enqueue when a newer subscription won", async () => { mocks.user.mockResolvedValue({ plan: "MAX", stripeSubscriptionId: "sub_new" }); await enqueueLegacyResubscribeNotice(canceled()); expect(mocks.enqueue).not.toHaveBeenCalled(); });
 it("checks both DB and live Stripe at delivery", async () => {
  expect(await legacyResubscribeStillEligible("legacy-resubscribe:user1:sub_old:2000", "Payer@example.test")).toBe(true);
  mocks.list.mockResolvedValue({ data: [{ status: "active" }], has_more: false });
  expect(await legacyResubscribeStillEligible("legacy-resubscribe:user1:sub_old:2000", "payer@example.test")).toBe(false);
  mocks.list.mockRejectedValue(new Error("Stripe unavailable"));
  await expect(legacyResubscribeStillEligible("legacy-resubscribe:user1:sub_old:2000", "payer@example.test")).rejects.toThrow();
 });
 it("keyless worker uses signed web read after local guard; direct web check never recurses", async () => {
  vi.stubEnv("STRIPE_SECRET_KEY", ""); vi.stubEnv("NEXTAUTH_SECRET", "test-shared-secret-for-worker"); vi.stubEnv("NEXTAUTH_URL", "https://www.rippleugc.com");
  const fetch = vi.fn().mockResolvedValue(new Response('{"eligible":false}', { status: 200 })); vi.stubGlobal("fetch", fetch);
  expect(await legacyResubscribeStillEligible("legacy-resubscribe:user1:sub_old:2000", "payer@example.test")).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1); expect(mocks.retrieve).not.toHaveBeenCalled();
  expect(await legacyResubscribeDirectEligibility("legacy-resubscribe:user1:sub_old:2000", "payer@example.test")).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1); expect(mocks.retrieve).toHaveBeenCalledTimes(1);
  mocks.user.mockResolvedValue({ plan: "MAX", stripeSubscriptionId: "sub_new" });
  expect(await legacyResubscribeStillEligible("legacy-resubscribe:user1:sub_old:2000", "payer@example.test")).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
 });
 it("keyed worker uses direct read without a web request", async () => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_qa_key"); const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  expect(await legacyResubscribeStillEligible("legacy-resubscribe:user1:sub_old:2000", "payer@example.test")).toBe(true);
  expect(fetch).not.toHaveBeenCalled(); expect(mocks.retrieve).toHaveBeenCalledTimes(1);
 });
 it("links to existing plan decision flow and discloses current prices", () => {
  const mail = renderLegacyResubscribeEmail(); expect(mail.html).toContain("/pricing/decide"); expect(mail.html).toContain("$69/month"); expect(mail.html).toContain("$99/month");
 });
});

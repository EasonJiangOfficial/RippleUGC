/**
 * lib/editor/__tests__/claim-onboarding-gate.test.ts — THE ONBOARDING GATE ON
 * CLAIMING (v2/editor-discord-join).
 *
 * Owner, verbatim (scope expansion, 2026-08-14): *"Also joining the Discord
 * should be in the editor onboarding flow... whatever else they have to do
 * before they're able to accept jobs"* — Discord + PayPal + a signed tax form
 * ALL block `claimEditRequest`, server-side, via
 * `lib/editor/onboarding.ts`'s `EDITOR_ONBOARDING_BLOCKS_CLAIMING`.
 *
 * `fake-marketplace-prisma.ts`'s `seedEditor` now defaults every editor to
 * FULLY ONBOARDED (see that file's docblock) — this suite is the one place
 * that deliberately seeds an INCOMPLETE editor, via `{ onboarded: false }` /
 * `seedEditorOnboarding`, to prove the refusal fires, and that a fully
 * onboarded editor is unaffected.
 *
 * Discord membership is a synthetic REST response for each seeded identity.
 * The real membership, payout, and onboarding guards run, including refusal
 * for an unlinked identity or a linked identity outside the configured guild.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.client;
  },
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));
vi.mock("@/lib/editor/request-emails", () => ({
  sendEditorClaimConfirmedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendEditorClaimReturnedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestClaimedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestDeliveredEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestReturnedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestCancelledEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorPostHeldEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorPostRescheduleEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  resolveMailableUser: vi.fn(async () => null),
}));

import { CLAIM_REFUSAL, claimEditRequest, createEditRequest } from "@/lib/editor/requests";

const CREATOR = "u_creator";
const ORG_A = "org_a";
const EDITOR = "ed_1";

async function seedFundedCreator() {
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A, name: "Nova" });
  await fake.seedCredits(CREATOR, 1000);
}

async function submitRequest(title: string) {
  const res = await createEditRequest({
    creatorUserId: CREATOR,
    plan: "MAX",
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    brandId: ORG_A,
    title,
  });
  if (!res.ok) throw new Error(`setup failed: ${res.reason}`);
  return res.editRequestId;
}

beforeEach(() => {
  fake.reset();
  vi.stubEnv("DISCORD_BOT_TOKEN", "synthetic-editor-onboarding-token");
  vi.stubEnv("DISCORD_COMMUNITY_GUILD_ID", "900000000000000001");
});
afterEach(() => vi.unstubAllEnvs());

describe("claimEditRequest — the onboarding gate", () => {
  it.each(["not_linked", "not_in_guild"] as const)("refuses Discord state %s even with PayPal and tax complete", async discord => {
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { brandId: ORG_A });
    fake.seedEditorOnboarding(EDITOR, { discord });
    const id = await submitRequest("Discord required");
    const result = await claimEditRequest(id, EDITOR, ORG_A);
    expect(result).toMatchObject({ ok: false, status: 403, reason: CLAIM_REFUSAL.NOT_ONBOARDED });
    if (!result.ok) expect(result.message).toMatch(/Discord/i);
    expect(fake.editRequests.get(id)).toMatchObject({ status: "AVAILABLE", editorUserId: null });
  });
  it("refuses NOT_ONBOARDED with no PayPal destination and no tax form on file", async () => {
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { brandId: ORG_A, onboarded: false });
    const id = await submitRequest("Needs onboarding");

    const result = await claimEditRequest(id, EDITOR, ORG_A);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(403);
      expect(result.reason).toBe(CLAIM_REFUSAL.NOT_ONBOARDED);
      // Names the outstanding step, not a bare "not onboarded".
      expect(result.message).toMatch(/PayPal payout email/i);
    }

    // ⚠️ Touches nothing — same discipline as the scope-refusal branch it sits
    // beside. The request must still be claimable once onboarding finishes.
    expect(fake.editRequests.get(id)!.status).toBe("AVAILABLE");
    expect(fake.editRequests.get(id)!.editorUserId).toBeNull();
  });

  it("refuses NOT_ONBOARDED with PayPal set but no tax form filed — names the tax step", async () => {
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { brandId: ORG_A, onboarded: false });
    fake.seedEditorOnboarding(EDITOR, { destination: true, taxForm: false });
    const id = await submitRequest("PayPal only");

    const result = await claimEditRequest(id, EDITOR, ORG_A);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe(CLAIM_REFUSAL.NOT_ONBOARDED);
      expect(result.message).toMatch(/tax form/i);
    }
  });

  it("a fully onboarded editor (the default seedEditor fixture) claims successfully", async () => {
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { brandId: ORG_A }); // onboarded defaults true
    const id = await submitRequest("Ready to claim");

    const result = await claimEditRequest(id, EDITOR, ORG_A);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.editRequestId).toBe(id);
    }
    expect(fake.editRequests.get(id)!.status).toBe("CLAIMED");
    expect(fake.editRequests.get(id)!.editorUserId).toBe(EDITOR);
  });

  it("an editor who finishes onboarding after an earlier refusal can then claim", async () => {
    await seedFundedCreator();
    fake.seedEditor(EDITOR, { brandId: ORG_A, onboarded: false });
    const id = await submitRequest("Two attempts");

    const first = await claimEditRequest(id, EDITOR, ORG_A);
    expect(first.ok).toBe(false);

    fake.seedEditorOnboarding(EDITOR); // now onboarded (both defaults true)
    const second = await claimEditRequest(id, EDITOR, ORG_A);
    expect(second.ok).toBe(true);
  });
});

/**
 * Org "editors may work outside" — CLAIM-only gate (owner 2026-08-17).
 *
 * An editor may claim an open marketplace job UNLESS they hold a seat on an
 * org whose `editorsMayWorkOutside` is false. In-flight work finishes.
 * Leaving the org (deleting the BrandTeamMember seat) restores claiming.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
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

import {
  CLAIM_REFUSAL,
  EDIT_REQUEST_STATUS,
  claimEditRequest,
  createEditRequest,
  deliverEditRequest,
  editDeliveryPrefix,
} from "@/lib/editor/requests";
import {
  orgRestrictsOutsideWorkMessage,
  orgSeatCostsOutsideWorkCopy,
} from "@/lib/editor/outside-work";

const CREATOR = "u_creator";
const ORG_A = "org_a";
const EDITOR = "ed_1";

const deliveryPath = (editRequestId: string) =>
  `${editDeliveryPrefix(editRequestId)}cut.mp4`;

function seedOrg(
  id: string,
  opts: { name?: string; editorsMayWorkOutside?: boolean } = {},
) {
  fake.seedUser({
    id,
    role: "BRAND",
    name: opts.name ?? "Acme Studio",
    brandName: opts.name ?? "Acme Studio",
    editorsMayWorkOutside: opts.editorsMayWorkOutside ?? true,
  });
}

async function seedFundedCreator(brandId: string | null = ORG_A) {
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId, name: "Nova" });
  await fake.seedCredits(CREATOR, 1000);
}

async function submitRequest(title: string, brandId: string | null) {
  const res = await createEditRequest({
    creatorUserId: CREATOR,
    plan: "MAX",
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    brandId,
    title,
  });
  if (!res.ok) throw new Error(`setup failed: ${res.reason}`);
  return res.editRequestId;
}

beforeEach(() => {
  fake.reset();
  vi.clearAllMocks();
});

describe("editorsMayWorkOutside — claim gate", () => {
  it("a no-org editor can always claim a marketplace job", async () => {
    await seedFundedCreator(null);
    fake.seedEditor(EDITOR, { globalScope: true });
    const id = await submitRequest("Open job", null);
    const res = await claimEditRequest(id, EDITOR, null);
    expect(res.ok).toBe(true);
  });

  it("a seated editor at a permissive org can claim an outside marketplace job", async () => {
    seedOrg(ORG_A, { editorsMayWorkOutside: true });
    await seedFundedCreator(null);
    fake.seedEditor(EDITOR, { globalScope: true, brandId: ORG_A });
    const id = await submitRequest("Outside job", null);
    const res = await claimEditRequest(id, EDITOR, null);
    expect(res.ok).toBe(true);
  });

  it("a seated editor at a restricted org CANNOT claim a new outside job", async () => {
    seedOrg(ORG_A, { name: "Acme Studio", editorsMayWorkOutside: false });
    await seedFundedCreator(null);
    fake.seedEditor(EDITOR, { globalScope: true, brandId: ORG_A });
    const id = await submitRequest("Outside job", null);
    const res = await claimEditRequest(id, EDITOR, null);
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.status).toBe(403);
    expect(res.reason).toBe(CLAIM_REFUSAL.ORG_RESTRICTS_OUTSIDE);
    expect(res.message).toBe(orgRestrictsOutsideWorkMessage("Acme Studio"));
    expect(res.message).toContain("Acme Studio");
    expect(res.message.toLowerCase()).not.toContain("cannot claim this");
    expect(res.message.toLowerCase()).not.toContain("limit");
    expect(fake.editRequests.get(id)!.status).toBe(EDIT_REQUEST_STATUS.AVAILABLE);
    expect(fake.editRequests.get(id)!.editorUserId).toBeNull();
  });

  it("the same restricted editor CAN still claim an inside job", async () => {
    seedOrg(ORG_A, { editorsMayWorkOutside: false });
    await seedFundedCreator(ORG_A);
    fake.seedEditor(EDITOR, { globalScope: true, brandId: ORG_A });
    const id = await submitRequest("Inside job", ORG_A);
    const res = await claimEditRequest(id, EDITOR, null);
    expect(res.ok).toBe(true);
  });

  it("the same restricted editor CAN still deliver a job claimed BEFORE the flip", async () => {
    seedOrg(ORG_A, { editorsMayWorkOutside: true });
    await seedFundedCreator(null);
    fake.seedEditor(EDITOR, { globalScope: true, brandId: ORG_A });
    const id = await submitRequest("Claimed before flip", null);
    const claimed = await claimEditRequest(id, EDITOR, null);
    expect(claimed.ok).toBe(true);

    const org = fake.users.get(ORG_A)!;
    org.editorsMayWorkOutside = false;

    const delivered = await deliverEditRequest(id, EDITOR, null, {
      assetPath: deliveryPath(id),
    });
    expect(delivered.ok).toBe(true);
    expect(fake.editRequests.get(id)!.status).toBe(EDIT_REQUEST_STATUS.DELIVERED);
    expect([...fake.editorEarnings.values()]).toHaveLength(1);
  });

  it("leaving the restricted org restores claiming with no other action", async () => {
    seedOrg(ORG_A, { name: "Acme Studio", editorsMayWorkOutside: false });
    await seedFundedCreator(null);
    fake.seedEditor(EDITOR, { globalScope: true, brandId: ORG_A });
    const blocked = await submitRequest("Blocked while seated", null);
    const refused = await claimEditRequest(blocked, EDITOR, null);
    expect(refused.ok).toBe(false);

    await (
      fake.client as {
        brandTeamMember: {
          deleteMany: (a: { where: Record<string, unknown> }) => Promise<{ count: number }>;
        };
      }
    ).brandTeamMember.deleteMany({ where: { userId: EDITOR, brandId: ORG_A } });

    const open = await submitRequest("After leave", null);
    const res = await claimEditRequest(open, EDITOR, null);
    expect(res.ok).toBe(true);
  });

  it("deliverEditRequest / releaseEditRequestByEditor source does NOT read the flag", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(join(here, "../requests.ts"), "utf8");
    const deliverStart = src.indexOf("export async function deliverEditRequest");
    const releaseStart = src.indexOf("export async function releaseEditRequestByEditor");
    const escalateStart = src.indexOf("export async function escalateEditRequestByEditor");
    expect(deliverStart).toBeGreaterThan(-1);
    expect(releaseStart).toBeGreaterThan(-1);
    expect(escalateStart).toBeGreaterThan(-1);
    const deliverSrc = src.slice(deliverStart, releaseStart);
    const releaseSrc = src.slice(releaseStart, escalateStart);
    expect(deliverSrc).not.toContain("editorsMayWorkOutside");
    expect(deliverSrc).not.toContain("findRestrictingEditorOrg");
    expect(releaseSrc).not.toContain("editorsMayWorkOutside");
    expect(releaseSrc).not.toContain("findRestrictingEditorOrg");
  });
});

describe("accept-screen copy", () => {
  it("names the org and says in-flight jobs still finish", () => {
    const copy = orgSeatCostsOutsideWorkCopy("Acme Studio");
    expect(copy).toContain("Acme Studio");
    expect(copy).toMatch(/cannot claim new outside marketplace jobs/i);
    expect(copy).toMatch(/already claimed will still finish/i);
  });
});

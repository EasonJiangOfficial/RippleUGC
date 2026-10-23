/**
 * Q12.2 — THE CLAIM RACE, DRIVEN THROUGH THE REAL HTTP HANDLER.
 *
 * Owner, verbatim: "Whoever takes it first gets their request... The video is
 * sent to all the editors and whoever takes the job is the one that actually
 * does the editing."
 *
 * ═══ WHY THIS EXISTS WHEN A LIB-LEVEL RACE TEST ALREADY DOES ═══════════════
 * `lib/editor/__tests__/marketplace-requests.test.ts` races `claimEditRequest`
 * directly. That proves the CAS. It does NOT prove the ROUTE preserves it — and
 * the route is what an editor's browser actually hits. Everything between the
 * two is real here: `withJsonErrorBoundary`, the `params` promise, the status
 * mapping, and the JSON body. The only stub is the SESSION (`requireEditor`),
 * because there is no other way to be two different editors in one process.
 *
 * ═══ WHAT MAKES IT NON-VACUOUS ═════════════════════════════════════════════
 * The assertion is on STATE (which editor id ended up on the row) and on the
 * two HTTP STATUSES, never on a spy count. The claim runs against the shared
 * fake Prisma whose `updateMany` is a genuine field-by-field guarded CAS — so
 * deleting a term from the production `where` makes this go red. That was
 * verified by mutation, not assumed; the counts are in the unit report.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.client;
  },
}));

// Notifications are best-effort side effects, not the contract under test.
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));

const mockRequireEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => mockRequireEditor(),
}));

import { POST as claimPOST } from "../[id]/claim/route";
import { createEditRequest, EDIT_REQUEST_STATUS } from "@/lib/editor/requests";

const CREATOR = "u_creator";
const ORG_A = "org_a";

function editorSession(userId: string, brandId: string | null = ORG_A) {
  return {
    userId,
    brandId,
    creatorUserIds: [],
    isHeadEditor: false,
    error: null,
  };
}

function claimRequest(id: string) {
  return claimPOST(
    new NextRequest(`http://localhost/api/editor/requests/${id}/claim`, {
      method: "POST",
    }),
    { params: Promise.resolve({ id }) },
  );
}

async function seedOpenRequest(): Promise<string> {
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A });
  await fake.seedCredits(CREATOR, 100);
  const created = await createEditRequest({
    creatorUserId: CREATOR,
    plan: "MAX",
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    brandId: ORG_A,
    title: "Gym bag essentials",
  });
  if (!created.ok) throw new Error(`setup failed: ${created.reason}`);
  return created.editRequestId;
}

beforeEach(() => {
  fake.reset();
  vi.clearAllMocks();
});

describe("POST /api/editor/requests/[id]/claim — the race", () => {
  it("two editors claim simultaneously: exactly one 200, the other 409", async () => {
    const id = await seedOpenRequest();
    fake.seedEditor("ed_1", { brandId: ORG_A });
    fake.seedEditor("ed_2", { brandId: ORG_A });

    // `requireEditor` is awaited as the FIRST statement of the handler, so the
    // two invocations consume these in the order Promise.all starts them.
    mockRequireEditor
      .mockResolvedValueOnce(editorSession("ed_1"))
      .mockResolvedValueOnce(editorSession("ed_2"));

    const [a, b] = await Promise.all([claimRequest(id), claimRequest(id)]);
    const statuses = [a.status, b.status].sort((x, y) => x - y);

    expect(statuses).toEqual([200, 409]);

    // Both responses carry a JSON body — the boundary's whole purpose, and the
    // loser's message is the one an editor actually reads.
    //
    // ⚠️ `reason` IS ASSERTED, NOT TOLERATED. The 6-job cap (owner 2026-08-08)
    // added a SECOND way to be refused, and the board renders the two
    // completely differently — a lost race keeps the Accept control live, a cap
    // refusal disables it. `toEqual` (not `toMatchObject`) so a refusal that
    // silently starts arriving without the machine-readable reason, or with the
    // WRONG one, fails here rather than in a UI nobody re-tests.
    const loser = a.status === 409 ? a : b;
    const winner = a.status === 200 ? a : b;
    await expect(loser.json()).resolves.toEqual({
      error: "Another editor already claimed this request.",
      reason: "ALREADY_CLAIMED",
    });
    // The winner's count feeds the board's capacity strip without a second
    // round trip. 1, because this editor held nothing before the claim.
    await expect(winner.json()).resolves.toEqual({
      ok: true,
      editRequestId: id,
      activeClaims: 1,
    });

    // ── STATE, not call counts: the row is owned by exactly ONE of them. ────
    const row = fake.editRequests.get(id)!;
    expect(row.status).toBe(EDIT_REQUEST_STATUS.CLAIMED);
    expect(["ed_1", "ed_2"]).toContain(row.editorUserId);
    expect(row.claimedAt).toBeInstanceOf(Date);
    // The delivery timer starts at the claim, not at the request.
    expect(row.deliveryDeadlineAt).toBeInstanceOf(Date);
  });

  it("ten simultaneous claims still produce exactly one winner", async () => {
    const id = await seedOpenRequest();
    for (let i = 0; i < 10; i += 1) {
      fake.seedEditor(`ed_${i}`, { brandId: ORG_A });
      mockRequireEditor.mockResolvedValueOnce(editorSession(`ed_${i}`));
    }

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => claimRequest(id)),
    );

    expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 409)).toHaveLength(9);
    expect(fake.editRequests.get(id)!.status).toBe(EDIT_REQUEST_STATUS.CLAIMED);
  });

  it("a claim after the winner's is 409, and never re-assigns the row", async () => {
    const id = await seedOpenRequest();
    fake.seedEditor("ed_1", { brandId: ORG_A });
    fake.seedEditor("ed_2", { brandId: ORG_A });

    mockRequireEditor.mockResolvedValueOnce(editorSession("ed_1"));
    expect((await claimRequest(id)).status).toBe(200);

    mockRequireEditor.mockResolvedValueOnce(editorSession("ed_2"));
    expect((await claimRequest(id)).status).toBe(409);

    expect(fake.editRequests.get(id)!.editorUserId).toBe("ed_1");
  });

  it("an out-of-scope editor gets 404, not 409 — no existence leak", async () => {
    const id = await seedOpenRequest();
    // Brand-scoped in a DIFFERENT org: the request is unreachable, and the
    // response must not distinguish "taken" from "does not exist".
    fake.seedEditor("ed_other", { brandId: "org_b" });
    mockRequireEditor.mockResolvedValueOnce(editorSession("ed_other", "org_b"));

    const res = await claimRequest(id);
    expect(res.status).toBe(404);
    expect(fake.editRequests.get(id)!.status).toBe(EDIT_REQUEST_STATUS.AVAILABLE);
    expect(fake.editRequests.get(id)!.editorUserId).toBeNull();
  });

  it("an UNPROVISIONED editor is refused 403 and claims nothing", async () => {
    const id = await seedOpenRequest();
    // A team seat, but no EditorProfile — marketplace access is an admin grant
    // (Q15), so this must fail CLOSED rather than default to brand scope.
    mockRequireEditor.mockResolvedValueOnce(editorSession("ed_unprovisioned"));

    const res = await claimRequest(id);
    expect(res.status).toBe(403);
    expect(fake.editRequests.get(id)!.editorUserId).toBeNull();
  });
});

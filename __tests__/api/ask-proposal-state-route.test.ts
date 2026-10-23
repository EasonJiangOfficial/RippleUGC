/**
 * `GET /api/inspiration/ask/proposal/[id]` — the READ door for a stored
 * proposal. It renders the card; it can never plan a row.
 *
 * The three properties worth pinning: it is gated NOW (not at proposal time), a
 * dead proposal is a 410 with the SAME sentence the confirm door uses, and a
 * proposal belonging to somebody else is indistinguishable from a dead one.
 *
 * ⚠️ 2026-08-31 — WHICH GATE IT IS CHANGED, WHAT THIS FILE PINS DID NOT. The
 * door was `requireSoftwareFeatureUser` (every sold tier, LITE included) until
 * the owner ruled *"Allow the new pro plan to have the inspiration page but
 * don't allow them to have the ripple agent"* (commit a2355efb3). It is now
 * `requireResearchAgentUser` — MAX, ADMIN and an active trial — the SAME guard
 * the Ask route itself is behind, so a proposal can never be readable by
 * someone who could not have made it. The mock and the "gated at READ time"
 * case moved with it; the door's own tier boundary is pinned in
 * lib/__tests__/plan-access-guards-edge-cases.test.ts, not here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const kv = vi.hoisted(() => new Map<string, string>());
const gates = vi.hoisted(() => ({ researchAgent: null as null | { status: number } }));

vi.mock("@/lib/rate-limit", () => ({
  sharedRedis: () => ({
    get: async (k: string) => kv.get(k) ?? null,
    set: async (k: string, v: string, ...opts: unknown[]) => {
      if (opts.includes("NX") && kv.has(k)) return null;
      kv.set(k, v);
      return "OK";
    },
  }),
}));
vi.mock("@/lib/plan", async () => {
  const { NextResponse } = await import("next/server");
  return {
    requireResearchAgentUser: async () =>
      gates.researchAgent
        ? { userId: null, error: NextResponse.json({ error: "gated" }, gates.researchAgent) }
        : { userId: "creator-1", error: null },
    // The read door prices the batch against the day cap so it can print the
    // refusal BEFORE the button. `null` = no cap, which keeps these cases about
    // the read door itself; the cap has its own suite.
    remainingPostsToday: async () => null,
    batchGateRemaining: () => null,
  };
});

const route = await import("@/app/api/inspiration/ask/proposal/[id]/route");
const { createAskProposal, markAskProposalApplied } = await import(
  "@/lib/inspiration/ask-proposal"
);
const { STALE_PROPOSAL_MESSAGE } = await import("@/lib/planner/batch-plan");

const get = (id: string) =>
  route.GET(new Request(`https://t/api/inspiration/ask/proposal/${id}`), {
    params: Promise.resolve({ id }),
  });

async function propose(userId = "creator-1"): Promise<string> {
  const created = await createAskProposal({
    userId,
    campaignId: "camp-1",
    items: [
      {
        referenceType: "TREND_VIDEO",
        referenceId: "trend-0",
        postUrl: null,
        handle: "@c0",
        thumbnailUrl: null,
        postedAt: null,
        hasScript: true,
      },
    ],
  });
  if (!created.ok) throw new Error("proposal not stored");
  return created.proposalId;
}

beforeEach(() => {
  kv.clear();
  gates.researchAgent = null;
});

describe("GET /api/inspiration/ask/proposal/[id]", () => {
  it("serves the stored rows, with the refs the STORE minted", async () => {
    const id = await propose();

    const body = await (await get(id)).json();

    expect(body.status).toBe("pending");
    expect(body.campaignId).toBe("camp-1");
    expect(body.items).toHaveLength(1);
    expect(body.items[0].ref).toBe(`${id}:0`);
    // The blob never carries model-written script text — only whether one exists.
    expect(body.items[0].hasScript).toBe(true);
    expect(body.items[0].script).toBeUndefined();
  });

  it("a dead proposal is 410 with the confirm door's own sentence", async () => {
    const id = await propose();
    kv.clear();

    const res = await get(id);

    expect(res.status).toBe(410);
    expect((await res.json()).error).toBe(STALE_PROPOSAL_MESSAGE);
  });

  it("somebody else's proposal reads exactly like a dead one", async () => {
    const id = await propose("creator-2");

    const res = await get(id);

    expect(res.status).toBe(410);
    // No "forbidden" — a distinct answer would confirm the id exists.
    expect((await res.json()).error).toBe(STALE_PROPOSAL_MESSAGE);
  });

  it("reports an already-confirmed proposal with the recorded ids", async () => {
    const id = await propose();
    await markAskProposalApplied(id, {
      createdPostIds: ["row-1"],
      skippedRefs: [],
    });

    const body = await (await get(id)).json();

    expect(body.status).toBe("applied");
    expect(body.createdPostIds).toEqual(["row-1"]);
  });

  it("is gated at READ time — a lapsed plan cannot even see the list", async () => {
    const id = await propose();
    gates.researchAgent = { status: 403 };

    expect((await get(id)).status).toBe(403);
  });

  it("echoes a stored phase so the card can print Stage before confirm", async () => {
    const created = await createAskProposal({
      userId: "creator-1",
      phase: "POSTED",
      items: [
        {
          referenceType: "TREND_VIDEO",
          referenceId: "trend-0",
          postUrl: null,
          handle: "@c0",
          thumbnailUrl: null,
          postedAt: null,
          hasScript: true,
        },
      ],
    });
    if (!created.ok) throw new Error("proposal not stored");

    const body = await (await get(created.proposalId)).json();
    expect(body.phase).toBe("POSTED");
  });

  it("a blob minted before the field existed still serves, with phase null", async () => {
    const id = "legacy-no-phase";
    kv.set(
      `ask-proposal:${id}`,
      JSON.stringify({
        id,
        userId: "creator-1",
        createdAt: "2026-08-01T00:00:00.000Z",
        campaignId: "camp-1",
        // Required on the ADD path since the confirm door became idempotent: a
        // blob with no identity cannot be confirmed safely and reads as expired.
        batchRunId: "run-legacy",
        items: [
          {
            ref: `${id}:0`,
            referenceType: "TREND_VIDEO",
            referenceId: "trend-0",
            postUrl: null,
            handle: "@c0",
            thumbnailUrl: null,
            postedAt: null,
            hasScript: true,
          },
        ],
      }),
    );

    const body = await (await get(id)).json();
    expect(body.status).toBe("pending");
    expect(body.phase).toBeNull();
    expect(body.items).toHaveLength(1);
  });
});

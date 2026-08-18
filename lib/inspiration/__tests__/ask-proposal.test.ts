/**
 * Tests for lib/inspiration/ask-proposal.ts — the server-held proposal store.
 *
 * Uses an in-memory fake implementing the subset of ioredis this module uses
 * (`get` + `set` with EX/NX). TTLs are tracked as absolute deadlines against a
 * fake clock so expiry can be tested without waiting an hour.
 *
 * The load-bearing case is `double confirm`: it is the one that mints duplicate
 * planner rows if it is wrong.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// ── In-memory fake ioredis ──────────────────────────────────────────────────
class FakeRedis {
  /** key → { value, expiresAtMs } */
  store = new Map<string, { value: string; expiresAtMs: number }>();
  now = 1_000_000;
  /** Set to an Error to make every command throw (simulated outage). */
  failWith: Error | null = null;

  private live(key: string) {
    const e = this.store.get(key);
    if (!e) return null;
    if (e.expiresAtMs <= this.now) {
      this.store.delete(key);
      return null;
    }
    return e;
  }

  async get(key: string): Promise<string | null> {
    if (this.failWith) throw this.failWith;
    return this.live(key)?.value ?? null;
  }

  async set(
    key: string,
    value: string,
    _ex?: "EX",
    ttlSec?: number,
    nx?: "NX",
  ): Promise<"OK" | null> {
    if (this.failWith) throw this.failWith;
    if (nx === "NX" && this.live(key)) return null;
    this.store.set(key, { value, expiresAtMs: this.now + (ttlSec ?? 0) * 1000 });
    return "OK";
  }

  /** Test helper: advance the fake clock. */
  advanceSec(sec: number) {
    this.now += sec * 1000;
  }
}

const fake = new FakeRedis();
vi.mock("@/lib/rate-limit", () => ({ sharedRedis: () => fake }));

import {
  createAskProposal,
  readAskProposal,
  claimAskProposal,
  markAskProposalApplied,
  normalizeProposalPhase,
  ASK_PROPOSAL_TTL_SECONDS,
  ASK_PROPOSAL_CLAIM_TTL_SECONDS,
  MAX_ASK_PROPOSAL_ROWS,
  type AskProposalItem,
  type AskProposalSummary,
} from "@/lib/inspiration/ask-proposal";
import { CREATIVE_PHASES } from "@/lib/planner/creative-phase";

const OWNER = "user_owner";

function items(n: number): Omit<AskProposalItem, "ref">[] {
  return Array.from({ length: n }, (_, i) => ({
    source: "PUBLIC_CREATOR_VIDEO" as const,
    videoId: `vid_${i}`,
    handle: `@creator${i}`,
    thumbnailUrl: `https://cdn.example/${i}.jpg`,
    postedAt: "2026-08-01T00:00:00.000Z",
    hasScript: i % 2 === 0,
  }));
}

async function createOwned(n = 3) {
  const res = await createAskProposal({ userId: OWNER, items: items(n) });
  if (!res.ok) throw new Error(`create failed: ${res.reason}`);
  return res.proposalId;
}

const SUMMARY: AskProposalSummary = {
  createdPostIds: ["post_a", "post_b"],
  skippedRefs: ["ref_c"],
};

beforeEach(() => {
  fake.store.clear();
  fake.now = 1_000_000;
  fake.failWith = null;
  vi.restoreAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("createAskProposal", () => {
  it("mints refs server-side as `${proposalId}:${i}`", async () => {
    const id = await createOwned(3);
    const got = await readAskProposal(id, OWNER);
    expect(got.status).toBe("pending");
    if (got.status !== "pending") return;
    expect(got.proposal.items.map((it) => it.ref)).toEqual([
      `${id}:0`,
      `${id}:1`,
      `${id}:2`,
    ]);
  });

  it("carries no script text — only hasScript", async () => {
    const id = await createOwned(2);
    const raw = await fake.get(`ask-proposal:${id}`);
    expect(raw).not.toBeNull();
    expect(raw!.toLowerCase()).not.toContain("transcript");
    const parsed = JSON.parse(raw!);
    for (const it of parsed.items) {
      expect(Object.keys(it).sort()).toEqual(
        ["handle", "hasScript", "postedAt", "ref", "source", "thumbnailUrl", "videoId"],
      );
    }
  });

  it("refuses over-cap rather than truncating", async () => {
    const res = await createAskProposal({
      userId: OWNER,
      items: items(MAX_ASK_PROPOSAL_ROWS + 1),
    });
    expect(res).toEqual({ ok: false, reason: "too_many" });
    expect(fake.store.size).toBe(0);
  });

  it("accepts exactly the cap", async () => {
    const res = await createAskProposal({
      userId: OWNER,
      items: items(MAX_ASK_PROPOSAL_ROWS),
    });
    expect(res.ok).toBe(true);
  });

  it("refuses an empty proposal", async () => {
    const res = await createAskProposal({ userId: OWNER, items: [] });
    expect(res).toEqual({ ok: false, reason: "empty" });
  });
});

describe("TTL", () => {
  it("is readable just before the TTL and expired just after", async () => {
    const id = await createOwned();

    fake.advanceSec(ASK_PROPOSAL_TTL_SECONDS - 1);
    expect((await readAskProposal(id, OWNER)).status).toBe("pending");

    fake.advanceSec(2);
    expect(await readAskProposal(id, OWNER)).toEqual({ status: "expired" });
  });

  it("an expired proposal cannot be claimed", async () => {
    const id = await createOwned();
    fake.advanceSec(ASK_PROPOSAL_TTL_SECONDS + 1);
    expect(await claimAskProposal(id, OWNER)).toEqual({ status: "expired" });
  });
});

describe("ownership", () => {
  it("a different user reads not-found, not forbidden", async () => {
    const id = await createOwned();
    // Identical to the missing/expired answer — the id space must not be
    // enumerable by watching which error comes back.
    expect(await readAskProposal(id, "user_other")).toEqual({ status: "expired" });
    expect(await readAskProposal("no-such-id", "user_other")).toEqual({
      status: "expired",
    });
  });

  it("a different user cannot claim, and does not consume the owner's claim", async () => {
    const id = await createOwned();
    expect(await claimAskProposal(id, "user_other")).toEqual({ status: "expired" });
    // The owner's confirm still works — the intruder must not have taken the lock.
    expect((await claimAskProposal(id, OWNER)).status).toBe("claimed");
  });
});

describe("double confirm", () => {
  it("two CONCURRENT confirms: exactly one claims, the other applies nothing", async () => {
    const id = await createOwned();
    const [a, b] = await Promise.all([
      claimAskProposal(id, OWNER),
      claimAskProposal(id, OWNER),
    ]);
    const claimed = [a, b].filter((r) => r.status === "claimed");
    expect(claimed).toHaveLength(1);
    expect([a, b].find((r) => r.status !== "claimed")).toEqual({
      status: "applying",
    });
  });

  it("a second confirm AFTER the apply returns the recorded summary", async () => {
    const id = await createOwned();
    const first = await claimAskProposal(id, OWNER);
    expect(first.status).toBe("claimed");
    await markAskProposalApplied(id, SUMMARY);

    const second = await claimAskProposal(id, OWNER);
    expect(second).toEqual({ status: "applied", summary: SUMMARY });
    // ...and the read path agrees, so the card renders the same result.
    expect(await readAskProposal(id, OWNER)).toEqual({
      status: "applied",
      summary: SUMMARY,
    });
  });

  it("N concurrent confirms hand exactly one caller the items to write", async () => {
    const id = await createOwned(5);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => claimAskProposal(id, OWNER)),
    );
    expect(results.filter((r) => r.status === "claimed")).toHaveLength(1);
  });

  it("an abandoned claim self-heals after the claim TTL", async () => {
    const id = await createOwned();
    expect((await claimAskProposal(id, OWNER)).status).toBe("claimed");
    // Winner crashed before markApplied.
    expect((await claimAskProposal(id, OWNER)).status).toBe("applying");

    fake.advanceSec(ASK_PROPOSAL_CLAIM_TTL_SECONDS + 1);
    expect((await claimAskProposal(id, OWNER)).status).toBe("claimed");
  });
});

describe("fail closed", () => {
  it("a Redis outage reads as expired, never as a usable proposal", async () => {
    const id = await createOwned();
    fake.failWith = new Error("ECONNREFUSED");

    expect(await readAskProposal(id, OWNER)).toEqual({ status: "expired" });
    expect(await claimAskProposal(id, OWNER)).toEqual({ status: "expired" });
  });

  it("a write that could not be stored reports unavailable, not a dead id", async () => {
    fake.failWith = new Error("ECONNREFUSED");
    const res = await createAskProposal({ userId: OWNER, items: items(2) });
    expect(res).toEqual({ ok: false, reason: "unavailable" });
  });

  it("a corrupt blob reads as expired", async () => {
    const id = await createOwned();
    await fake.set(`ask-proposal:${id}`, "{not json", "EX", 3600);
    expect(await readAskProposal(id, OWNER)).toEqual({ status: "expired" });
  });

  it("a corrupt summary reads as in-flight, never as pending", async () => {
    const id = await createOwned();
    await claimAskProposal(id, OWNER);
    await fake.set(`ask-proposal:${id}:applied`, "{not json", "EX", 3600);
    // "pending" here would invite a second apply.
    expect(await readAskProposal(id, OWNER)).toEqual({ status: "applying" });
  });
});

describe("normalizeProposalPhase — clamped, never refused", () => {
  it.each([...CREATIVE_PHASES])("keeps %s", (phase) => {
    expect(normalizeProposalPhase(phase)).toBe(phase);
  });

  it("is case-insensitive", () => {
    expect(normalizeProposalPhase("posted")).toBe("POSTED");
    expect(normalizeProposalPhase("Filming")).toBe("FILMING");
    expect(normalizeProposalPhase("  editing  ")).toBe("EDITING");
  });

  it.each(["SHIPPED", "DONE", "PUBLISHED", "???", "", 0, true, null, undefined, { phase: "POSTED" }])(
    "clamps %j to NOT_STARTED instead of refusing",
    (raw) => {
      expect(normalizeProposalPhase(raw)).toBe("NOT_STARTED");
    },
  );
});

describe("a Redis blob minted before phase existed still parses", () => {
  it("reads pending, with the key absent, not as expired", async () => {
    const id = "legacy-no-phase";
    const blob = {
      id,
      userId: OWNER,
      createdAt: "2026-08-01T00:00:00.000Z",
      campaignId: null,
      items: [
        {
          ref: `${id}:0`,
          source: "TREND_VIDEO",
          videoId: "trend-0",
          handle: "@c0",
          thumbnailUrl: null,
          postedAt: null,
          hasScript: true,
        },
      ],
    };
    expect(blob).not.toHaveProperty("phase");
    await fake.set(`ask-proposal:${id}`, JSON.stringify(blob), "EX", 3600);

    const got = await readAskProposal(id, OWNER);
    expect(got.status).toBe("pending");
    if (got.status !== "pending") return;
    expect(got.proposal.phase).toBeUndefined();
    expect(got.proposal.items).toHaveLength(1);
  });
});

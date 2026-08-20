/**
 * Outstand webhook receiver — the contract that keeps a published post from
 * sitting "pending" forever, and keeps a forged caller from claiming one did.
 *
 * Locked here:
 *   - a valid sha256=<hex> HMAC over the RAW body is accepted;
 *   - a tampered body (same signature) is rejected 401 and writes nothing;
 *   - a missing OUTSTAND_WEBHOOK_SECRET fails CLOSED (503), never accepts;
 *   - the same event delivered twice applies exactly once (Outstand retries
 *     up to 5 times);
 *   - partial success settles each PostTarget independently;
 *   - accountId works as a STRING (post events) and as a NUMBER
 *     (account.token_expired).
 *
 * Prisma is a small stateful fake so the atomic-claim idempotency is really
 * exercised rather than asserted on call counts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { createHmac } from "crypto";

interface FakeTarget {
  id: string;
  scheduledPostId: string;
  providerPostId: string | null;
  connectedAccountId: string;
  status: string;
  platformPostId: string | null;
  publishedAt: Date | null;
  updatedAt: Date;
  account: {
    providerAccountId: string;
    provider: string;
    platform: string;
    username: string;
    needsReauthAt: Date | null;
    disconnectedAt: Date | null;
  };
}

const db: { targets: FakeTarget[]; logs: unknown[] } = { targets: [], logs: [] };

/** The import ingest is mocked here — this suite proves the ROUTING, not the
 *  ingest (lib/providers/__tests__/outstand-import.test.ts covers that). */
const mockApplyImportEvent = vi.fn(async (..._args: unknown[]) => ({ synced: 3 }));
vi.mock("@/lib/providers/outstand-import", () => ({
  applyOutstandImportEvent: (...args: unknown[]) => mockApplyImportEvent(...args),
}));

function matchesStatus(status: string, filter: unknown): boolean {
  if (filter === undefined) return true;
  if (typeof filter === "string") return status === filter;
  const inList = (filter as { in?: string[] }).in;
  return inList ? inList.includes(status) : true;
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    postTarget: {
      findFirst: async ({ where }: any) =>
        db.targets.find(
          (t) =>
            t.providerPostId === where.providerPostId &&
            t.account.providerAccountId === where.connectedAccount.providerAccountId,
        )
          ? (() => {
              const t = db.targets.find(
                (x) =>
                  x.providerPostId === where.providerPostId &&
                  x.account.providerAccountId ===
                    where.connectedAccount.providerAccountId,
              )!;
              return {
                id: t.id,
                scheduledPostId: t.scheduledPostId,
                connectedAccountId: t.connectedAccountId,
                connectedAccount: {
                  platform: t.account.platform,
                  username: t.account.username,
                },
              };
            })()
          : null,
      findMany: async ({ where }: any) =>
        db.targets
          .filter(
            (t) =>
              t.status === where.status &&
              t.providerPostId !== null &&
              t.account.provider === where.connectedAccount.provider &&
              t.updatedAt < where.updatedAt.lt,
          )
          .map((t) => ({ providerPostId: t.providerPostId })),
      updateMany: async ({ where, data }: any) => {
        const hits = db.targets.filter(
          (t) => t.id === where.id && matchesStatus(t.status, where.status),
        );
        for (const t of hits) Object.assign(t, data);
        return { count: hits.length };
      },
    },
    postLog: { create: async (args: unknown) => db.logs.push(args) },
    connectedAccount: {
      updateMany: async ({ where, data }: any) => {
        const hits = db.targets
          .map((t) => t.account)
          .filter(
            (a) =>
              a.providerAccountId === where.providerAccountId &&
              a.provider === where.provider &&
              a.needsReauthAt === null &&
              a.disconnectedAt === null,
          );
        for (const a of hits) Object.assign(a, data);
        return { count: hits.length };
      },
    },
  },
}));

const mockRecompute = vi.fn();
vi.mock("@/lib/posts/recompute-status", () => ({
  recomputeScheduledPostStatusAfterRecovery: async (...a: unknown[]) => mockRecompute(...a),
}));

const mockClearNeedsReauth = vi.fn();
const mockStampNeedsReauth = vi.fn();
vi.mock("@/lib/posts/needs-reauth", () => ({
  clearNeedsReauth: async (...a: unknown[]) => mockClearNeedsReauth(...a),
  stampNeedsReauthIfHardFailure: async (...a: unknown[]) => mockStampNeedsReauth(...a),
}));

const SECRET = "whsec_test_outstand";

function target(over: Partial<FakeTarget> = {}): FakeTarget {
  return {
    id: "tgt_1",
    scheduledPostId: "sp_1",
    providerPostId: "9dyJS",
    connectedAccountId: "ca_1",
    status: "PUBLISHING",
    platformPostId: null,
    publishedAt: null,
    updatedAt: new Date("2026-08-19T00:00:00Z"),
    account: {
      providerAccountId: "a1B2c3",
      provider: "OUTSTAND",
      platform: "INSTAGRAM",
      username: "x",
      needsReauthAt: null,
      disconnectedAt: null,
    },
    ...over,
  };
}

function signed(body: unknown, opts: { secret?: string; body?: string } = {}) {
  const raw = opts.body ?? JSON.stringify(body);
  const sig = createHmac("sha256", opts.secret ?? SECRET)
    .update(JSON.stringify(body), "utf8")
    .digest("hex");
  return new NextRequest("https://www.rippleugc.com/api/webhooks/outstand", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-outstand-signature": `sha256=${sig}`,
    },
    body: raw,
  });
}

const publishedEvent = (accountId: unknown = "a1B2c3") => ({
  event: "post.published",
  timestamp: "2026-08-19T10:00:00Z",
  data: {
    postId: "9dyJS",
    orgId: "org_abc",
    socialAccounts: [
      {
        accountId,
        network: "threads",
        username: "@x",
        platformPostId: "123",
        platformPostUrl: "https://example.test/p/123",
      },
    ],
  },
});

describe("POST /api/webhooks/outstand", () => {
  beforeEach(() => {
    db.targets = [target()];
    db.logs = [];
    vi.clearAllMocks();
    process.env.OUTSTAND_WEBHOOK_SECRET = SECRET;
  });
  afterEach(() => {
    delete process.env.OUTSTAND_WEBHOOK_SECRET;
  });

  it("accepts a valid signature and marks the target published", async () => {
    const { POST } = await import("../route");
    const res = await POST(signed(publishedEvent()));
    expect(res.status).toBe(200);
    expect(db.targets[0].status).toBe("PUBLISHED");
    expect(db.targets[0].platformPostId).toBe("123");
    expect(mockRecompute).toHaveBeenCalledWith("sp_1");
    expect(mockClearNeedsReauth).toHaveBeenCalledWith("ca_1");
  });

  it("rejects a tampered body with 401 and writes nothing", async () => {
    const { POST } = await import("../route");
    const evt = publishedEvent();
    // Signature computed over `evt`, body swaps in a different platformPostId.
    const tampered = JSON.stringify(evt).replace('"123"', '"999"');
    const res = await POST(signed(evt, { body: tampered }));
    expect(res.status).toBe(401);
    expect(db.targets[0].status).toBe("PUBLISHING");
    expect(mockRecompute).not.toHaveBeenCalled();
  });

  it("rejects a signature made with the wrong secret", async () => {
    const { POST } = await import("../route");
    const res = await POST(signed(publishedEvent(), { secret: "wrong" }));
    expect(res.status).toBe(401);
    expect(db.targets[0].status).toBe("PUBLISHING");
  });

  it("fails CLOSED when OUTSTAND_WEBHOOK_SECRET is unset", async () => {
    delete process.env.OUTSTAND_WEBHOOK_SECRET;
    const { POST } = await import("../route");
    const res = await POST(signed(publishedEvent()));
    expect(res.status).toBe(503);
    expect(db.targets[0].status).toBe("PUBLISHING");
  });

  it("applies the same event only once when Outstand retries it", async () => {
    const { POST } = await import("../route");
    await POST(signed(publishedEvent()));
    const firstPublishedAt = db.targets[0].publishedAt;
    expect(db.logs).toHaveLength(1);

    await POST(signed(publishedEvent()));
    expect(db.targets[0].status).toBe("PUBLISHED");
    expect(db.targets[0].publishedAt).toBe(firstPublishedAt);
    expect(db.logs).toHaveLength(1); // no second Activity-Log line
    expect(mockRecompute).toHaveBeenCalledTimes(1); // no second email/notification
  });

  it("settles each target independently on a partial success", async () => {
    db.targets = [
      target({ id: "tgt_ig", connectedAccountId: "ca_ig" }),
      target({
        id: "tgt_tt",
        connectedAccountId: "ca_tt",
        account: {
          providerAccountId: "d4E5f6",
          provider: "OUTSTAND",
          platform: "TIKTOK",
          username: "y",
          needsReauthAt: null,
          disconnectedAt: null,
        },
      }),
    ];
    const { POST } = await import("../route");
    const res = await POST(
      signed({
        event: "post.error",
        timestamp: "2026-08-19T10:00:00Z",
        data: {
          postId: "9dyJS",
          orgId: "org_abc",
          socialAccounts: [
            { accountId: "a1B2c3", network: "instagram", username: "@x", platformPostId: "123" },
            { accountId: "d4E5f6", network: "tiktok", username: "@y", error: "Rate limit exceeded" },
          ],
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(db.targets[0].status).toBe("PUBLISHED");
    expect(db.targets[0].platformPostId).toBe("123");
    expect(db.targets[1].status).toBe("FAILED");
    expect(mockStampNeedsReauth).toHaveBeenCalledWith("ca_tt", "Rate limit exceeded");
    // One recompute for the one parent post, not one per target.
    expect(mockRecompute).toHaveBeenCalledTimes(1);
  });

  it("accepts accountId as a NUMBER on account.token_expired", async () => {
    db.targets = [
      target({
        account: {
          providerAccountId: "42",
          provider: "OUTSTAND",
          platform: "INSTAGRAM",
          username: "x",
          needsReauthAt: null,
          disconnectedAt: null,
        },
      }),
    ];
    const { POST } = await import("../route");
    const evt = {
      event: "account.token_expired",
      timestamp: "2026-08-19T10:00:00Z",
      data: {
        orgId: "org_abc",
        accountId: 42,
        network: "instagram",
        username: "@x",
        error: "Failed to refresh Instagram token",
      },
    };
    const res = await POST(signed(evt));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ stamped: 1 });
    const stampedAt = db.targets[0].account.needsReauthAt;
    expect(stampedAt).toBeInstanceOf(Date);

    // Redelivery must not bump the original detection time.
    await POST(signed(evt));
    expect(db.targets[0].account.needsReauthAt).toBe(stampedAt);
  });

  it("accepts accountId as a STRING on post events", async () => {
    const { POST } = await import("../route");
    const res = await POST(signed(publishedEvent("a1B2c3")));
    expect(res.status).toBe(200);
    expect(db.targets[0].status).toBe("PUBLISHED");
  });

  // The back-catalogue leg — routed to the import ingest, not ignored. The
  // handler itself is covered in lib/providers/__tests__/outstand-import.test.ts;
  // what is locked HERE is that the route reaches it and passes the raw `data`
  // through, and that a post-event redelivery is unaffected.
  it.each(["import.completed", "import.failed"])(
    "routes %s to the import ingest",
    async (event) => {
      const { POST } = await import("../route");
      const data = { import_id: "RP8Hd", status: "completed", imported: 42 };
      const res = await POST(signed({ event, timestamp: "t", data }));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ event, synced: 3 });
      expect(mockApplyImportEvent).toHaveBeenCalledWith(event, data);
      // Publishing state is untouched by an import event.
      expect(db.targets[0].status).toBe("PUBLISHING");
    },
  );

  it("still acknowledges an unknown event without touching anything", async () => {
    const { POST } = await import("../route");
    const res = await POST(
      signed({ event: "something.new", timestamp: "t", data: {} }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ignored: "something.new" });
    expect(mockApplyImportEvent).not.toHaveBeenCalled();
    expect(db.targets[0].status).toBe("PUBLISHING");
  });
  // ── The import ingest is now reachable from a public endpoint ──────────────
  // Before this branch, import.* was a bare acknowledgement that touched
  // nothing. It now fans out API calls and writes PlatformPost rows, so the
  // signature gate is the only thing standing in front of it.

  it("rejects a FORGED import.completed 401 and never reaches the ingest", async () => {
    const { POST } = await import("../route");
    const evt = { event: "import.completed", timestamp: "t", data: { import_id: "RP8Hd", imported: 999 } };
    const res = await POST(signed(evt, { secret: "attacker-guess" }));
    expect(res.status).toBe(401);
    expect(mockApplyImportEvent).not.toHaveBeenCalled();
  });

  it("fails CLOSED on import.completed when the secret is unset", async () => {
    delete process.env.OUTSTAND_WEBHOOK_SECRET;
    const { POST } = await import("../route");
    const res = await POST(
      signed({ event: "import.completed", timestamp: "t", data: { import_id: "RP8Hd" } }),
    );
    expect(res.status).toBe(503);
    expect(mockApplyImportEvent).not.toHaveBeenCalled();
  });

  it("acks 200 when the ingest throws — a 500 would buy five identical crawls", async () => {
    mockApplyImportEvent.mockRejectedValueOnce(new Error("Outstand 500 mid-sync"));
    const { POST } = await import("../route");
    const res = await POST(
      signed({ event: "import.completed", timestamp: "t", data: { import_id: "RP8Hd", imported: 4 } }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, handlerError: true });
  });

  it("passes an absent data block through as {} rather than crashing", async () => {
    const { POST } = await import("../route");
    const res = await POST(signed({ event: "import.completed", timestamp: "t" }));
    expect(res.status).toBe(200);
    expect(mockApplyImportEvent).toHaveBeenCalledWith("import.completed", {});
  });
});

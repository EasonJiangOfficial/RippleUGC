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

// `after()` runs post-response. Captured here so a test can drain it and see
// the ingest the real platform would run after the 200 is already on the wire.
const afterTasks: (() => unknown)[] = [];
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    // Stored, NOT started. `after()` work must not have run by the time the
    // response is returned — that is the property under test.
    after: (fn: () => unknown) => {
      afterTasks.push(fn);
    },
  };
});

/** Drain everything `after()` queued. */
async function flushAfter(): Promise<void> {
  await Promise.all(afterTasks.splice(0).map((fn) => fn()));
}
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

      // ACKNOWLEDGED FIRST, ingested after. A full-history sync of the account
      // this feature exists for (191 posts × ~1.2s per analytics call) runs for
      // MINUTES; Outstand's request timeout is 30s and it redelivers 5x on
      // anything else, so an inline ingest would guarantee a timeout and five
      // overlapping syncs of the same account.
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ event, deferred: true });
      expect(mockApplyImportEvent).not.toHaveBeenCalled();

      await flushAfter();
      expect(mockApplyImportEvent).toHaveBeenCalledWith(event, data);
      // Publishing state is untouched by an import event.
      expect(db.targets[0].status).toBe("PUBLISHING");
    },
  );

  // ─── The deferred ingest, adversarially ───────────────────────────────────
  //
  // `after()` moved the ingest OUT of the request. Two things that were free
  // while it ran inline are not free any more, and neither is visible in the
  // response body:
  //   1. the auth gate now decides whether BACKGROUND work gets scheduled, not
  //      just whether a response is 200 — a forged caller who can queue a full
  //      account sync has an unauthenticated way to burn our Outstand rate
  //      budget, whatever status code they get back;
  //   2. a throw inside `after()` happens with the 200 already on the wire, so
  //      nothing is left to catch it but the route itself.
  it("a FORGED signature schedules no background ingest at all", async () => {
    afterTasks.length = 0;
    const { POST } = await import("../route");
    const evt = {
      event: "import.completed",
      timestamp: "t",
      data: { import_id: "RP8Hd", imported: 42 },
    };

    const res = await POST(signed(evt, { secret: "wrong" }));

    expect(res.status).toBe(401);
    expect(afterTasks).toHaveLength(0);
    await flushAfter();
    expect(mockApplyImportEvent).not.toHaveBeenCalled();
  });

  it("an unconfigured secret schedules no background ingest either", async () => {
    afterTasks.length = 0;
    delete process.env.OUTSTAND_WEBHOOK_SECRET;
    const { POST } = await import("../route");

    const res = await POST(
      signed({
        event: "import.completed",
        timestamp: "t",
        data: { import_id: "RP8Hd", imported: 42 },
      }),
    );

    expect(res.status).toBe(503);
    expect(afterTasks).toHaveLength(0);
  });

  it("swallows a deferred ingest failure instead of rejecting after the 200", async () => {
    afterTasks.length = 0;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockApplyImportEvent.mockRejectedValueOnce(new Error("outstand 500"));
    const { POST } = await import("../route");

    const res = await POST(
      signed({
        event: "import.completed",
        timestamp: "t",
        data: { import_id: "RP8Hd", imported: 42 },
      }),
    );
    expect(res.status).toBe(200);

    // The response is already sent, so an escaping rejection is an unhandled
    // rejection in the serverless runtime — not a 500 anyone ever sees, and on
    // this suite's own config an `Errors 1 error` teardown failure.
    await expect(flushAfter()).resolves.not.toThrow();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("deferred import.completed ingest failed"),
      "outstand 500",
    );
    errorSpy.mockRestore();
  });

  // Outstand retries up to 5 times. Every redelivery of an import event now
  // schedules its OWN background full sync, which is only safe because the
  // ingest is upsert-only — worth pinning that the route does not pretend to
  // deduplicate something it does not deduplicate.
  it("redelivery schedules the ingest again, and each one is acknowledged", async () => {
    afterTasks.length = 0;
    const { POST } = await import("../route");
    const evt = {
      event: "import.completed",
      timestamp: "t",
      data: { import_id: "RP8Hd", imported: 42 },
    };

    for (let i = 0; i < 5; i++) expect((await POST(signed(evt))).status).toBe(200);

    expect(afterTasks).toHaveLength(5);
    await flushAfter();
    expect(mockApplyImportEvent).toHaveBeenCalledTimes(5);
  });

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
});

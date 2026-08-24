/**
 * Unit tests for the Creator-Marketplace inquiry module
 * (`lib/marketplace/inquiry.ts`) — the marketplace's only PUBLIC write surface
 * plus the creator-scoped inbox reads/mutations.
 *
 * The module's docblock promises privacy + ownership invariants; these tests pin
 * every one:
 *   - submitInquiry resolves the target from the SLUG via a public-safe
 *     findFirst (listed + claimed + non-deleted) and 404s otherwise;
 *   - the submitter IP is stored ONLY as an HMAC (sourceIpHash), never the raw
 *     IP, and the HMAC is deterministic + keyed (≠ the input);
 *   - the creator is best-effort notified WITHOUT the message body (name only),
 *     and a notification failure never bubbles;
 *   - the inbox is creatorId-scoped, defaults to {NEW,READ}, newest-first, maps
 *     Date→ISO, and never returns sourceIpHash;
 *   - updateInquiryStatus is IDOR-safe (updateMany where {id, creatorId}) and
 *     reports matched/not-matched via count;
 *   - the zod input schema trims + bounds every field.
 *
 * Mocked: `@/lib/prisma` (the data boundary — portfolio.findFirst,
 * creatorInquiry.create/findMany/updateMany/count) and `@/lib/notification-service`
 * (createNotification — asserted to receive NAME only, no body text). The REAL
 * `hmac` runs (with a test-set NEXTAUTH_SECRET) so we can prove the stored hash
 * is the keyed digest, not the raw IP.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mocks ─────────────────────────────────────────────────────────────────

const mockPrisma = vi.hoisted(() => ({
  user: { findFirst: vi.fn() },
  portfolio: { findFirst: vi.fn() },
  creatorInquiry: {
    create: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
    count: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockCreateNotification = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notification-service", () => ({
  createNotification: (args: unknown) => mockCreateNotification(args),
}));

import {
  submitInquiry,
  listCreatorInquiries,
  updateInquiryStatus,
  countNewInquiries,
  hmac,
  isInquiryStatus,
  inquiryInputSchema,
} from "@/lib/marketplace/inquiry";

// A real, keyed HMAC secret so the digest is deterministic + reversible-proof.
const SECRET = "test-nextauth-secret-for-hmac";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_SECRET = SECRET;
  // Default: creator-notification resolves OK (best-effort).
  mockCreateNotification.mockResolvedValue({ ok: true, notificationId: "n1" });
});

// ─── hmac ────────────────────────────────────────────────────────────────────

describe("hmac", () => {
  it("is deterministic for the same value", () => {
    expect(hmac("1.2.3.4")).toBe(hmac("1.2.3.4"));
  });

  it("does NOT return the raw input (it's a keyed digest)", () => {
    const out = hmac("1.2.3.4");
    expect(out).not.toBe("1.2.3.4");
    expect(out).not.toContain("1.2.3.4");
    // sha256 hex digest length.
    expect(out).toMatch(/^[0-9a-f]{64}$/);
  });

  it("differs for different inputs", () => {
    expect(hmac("1.2.3.4")).not.toBe(hmac("5.6.7.8"));
  });

  it("is keyed on NEXTAUTH_SECRET (a different key → a different digest)", () => {
    const a = hmac("1.2.3.4");
    process.env.NEXTAUTH_SECRET = "a-totally-different-secret";
    const b = hmac("1.2.3.4");
    expect(a).not.toBe(b);
  });
});

// ─── isInquiryStatus ──────────────────────────────────────────────────────────

describe("isInquiryStatus", () => {
  it.each(["NEW", "READ", "ARCHIVED", "SPAM"])("accepts %s", (s) => {
    expect(isInquiryStatus(s)).toBe(true);
  });

  it.each(["new", "read", "", "DELETED", "PENDING", "Spam"])(
    "rejects %s",
    (s) => {
      expect(isInquiryStatus(s)).toBe(false);
    },
  );
});

// ─── inquiryInputSchema ───────────────────────────────────────────────────────

describe("inquiryInputSchema", () => {
  const valid = {
    fromName: "Jane Brand",
    fromEmail: "jane@brand.com",
    message: "We'd love to collaborate on a campaign with you soon.",
  };

  it("accepts a valid minimal input (fromBrand optional)", () => {
    const r = inquiryInputSchema.safeParse(valid);
    expect(r.success).toBe(true);
  });

  it("rejects an empty name", () => {
    const r = inquiryInputSchema.safeParse({ ...valid, fromName: "" });
    expect(r.success).toBe(false);
  });

  it("rejects a whitespace-only name (trim then min(1))", () => {
    const r = inquiryInputSchema.safeParse({ ...valid, fromName: "   " });
    expect(r.success).toBe(false);
  });

  it("rejects an over-long name (>120)", () => {
    const r = inquiryInputSchema.safeParse({
      ...valid,
      fromName: "x".repeat(121),
    });
    expect(r.success).toBe(false);
  });

  it("rejects an invalid email", () => {
    const r = inquiryInputSchema.safeParse({ ...valid, fromEmail: "not-an-email" });
    expect(r.success).toBe(false);
  });

  it("rejects a too-short message (<10 chars after trim)", () => {
    const r = inquiryInputSchema.safeParse({ ...valid, message: "too short" });
    expect(r.success).toBe(false);
  });

  it("rejects a too-long message (>4000)", () => {
    const r = inquiryInputSchema.safeParse({
      ...valid,
      message: "x".repeat(4001),
    });
    expect(r.success).toBe(false);
  });

  it("trims name, email, brand, and message", () => {
    const r = inquiryInputSchema.safeParse({
      fromName: "  Jane Brand  ",
      fromEmail: "  jane@brand.com  ",
      fromBrand: "  Acme  ",
      message: "  We'd love to work together on something cool.  ",
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.fromName).toBe("Jane Brand");
      expect(r.data.fromEmail).toBe("jane@brand.com");
      expect(r.data.fromBrand).toBe("Acme");
      expect(r.data.message).toBe(
        "We'd love to work together on something cool.",
      );
    }
  });

  it("a message that is only short after trimming is rejected", () => {
    // 9 visible chars padded to look long — must fail the trimmed min(10).
    const r = inquiryInputSchema.safeParse({ ...valid, message: "   short    " });
    expect(r.success).toBe(false);
  });
});

// ─── submitInquiry · resolution + 404s ────────────────────────────────────────

const validInput = {
  fromName: "Jane Brand",
  fromEmail: "jane@brand.com",
  fromBrand: "Acme",
  message: "We'd love to collaborate on a campaign with you soon.",
};

describe("submitInquiry · target resolution + 404", () => {
  it("resolves the creator by marketplaceSlug first, then loads any non-deleted portfolio", async () => {
    mockPrisma.user.findFirst.mockResolvedValue({ id: "creator-1" });
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    await submitInquiry("katie", validInput, "1.2.3.4");
    const userWhere = mockPrisma.user.findFirst.mock.calls[0][0].where;
    expect(userWhere).toEqual({
      marketplaceSlug: "katie",
      role: "CREATOR",
      marketplaceHidden: false,
    });
    const pfWhere = mockPrisma.portfolio.findFirst.mock.calls[0][0].where;
    expect(pfWhere.userId).toBe("creator-1");
    expect(pfWhere.status).toEqual({ not: "DELETED" });
    expect(pfWhere.marketplaceListed).toBeUndefined();
  });

  it("404s when the slug does not resolve to a public creator", async () => {
    mockPrisma.user.findFirst.mockResolvedValue(null);
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    const r = await submitInquiry("nope", validInput, "1.2.3.4");
    expect(r).toEqual({ ok: false, status: 404, error: "Creator not found." });
    expect(mockPrisma.creatorInquiry.create).not.toHaveBeenCalled();
  });

  it("404s when the creator has no Portfolio row to attach the inquiry to", async () => {
    mockPrisma.user.findFirst.mockResolvedValue({ id: "creator-1" });
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    const r = await submitInquiry("katie", validInput, "1.2.3.4");
    expect(r).toEqual({ ok: false, status: 404, error: "Creator not found." });
    expect(mockPrisma.creatorInquiry.create).not.toHaveBeenCalled();
  });

  it("does not notify when resolution fails", async () => {
    mockPrisma.user.findFirst.mockResolvedValue(null);
    mockPrisma.portfolio.findFirst.mockResolvedValue(null);
    await submitInquiry("nope", validInput, "1.2.3.4");
    expect(mockCreateNotification).not.toHaveBeenCalled();
  });
});

// ─── submitInquiry · happy path ───────────────────────────────────────────────

describe("submitInquiry · happy path persistence", () => {
  beforeEach(() => {
    mockPrisma.user.findFirst.mockResolvedValue({ id: "creator-1" });
    mockPrisma.portfolio.findFirst.mockResolvedValue({
      id: "portfolio-1",
      userId: "creator-1",
    });
    mockPrisma.creatorInquiry.create.mockResolvedValue({ id: "inq-1" });
  });

  it("succeeds when the slug is marketplaceSlug and the portfolio is unlisted", async () => {
    mockPrisma.portfolio.findFirst.mockResolvedValue({
      id: "portfolio-unlisted",
      userId: "creator-1",
    });
    const r = await submitInquiry("katie", validInput, "1.2.3.4");
    expect(r).toEqual({ ok: true, id: "inq-1" });
    const data = mockPrisma.creatorInquiry.create.mock.calls[0][0].data;
    expect(data.portfolioId).toBe("portfolio-unlisted");
  });

  it("creates a CreatorInquiry scoped to the resolved creator + portfolio, status NEW", async () => {
    const r = await submitInquiry("katie", validInput, "1.2.3.4");
    expect(r).toEqual({ ok: true, id: "inq-1" });
    const data = mockPrisma.creatorInquiry.create.mock.calls[0][0].data;
    expect(data.creatorId).toBe("creator-1");
    expect(data.portfolioId).toBe("portfolio-1");
    expect(data.status).toBe("NEW");
    expect(data.fromName).toBe("Jane Brand");
    expect(data.fromEmail).toBe("jane@brand.com");
    expect(data.fromBrand).toBe("Acme");
    expect(data.message).toBe(validInput.message);
  });

  it("stores the IP ONLY as an HMAC (sourceIpHash === hmac(ip), never the raw IP)", async () => {
    const ip = "203.0.113.7";
    await submitInquiry("katie", validInput, ip);
    const data = mockPrisma.creatorInquiry.create.mock.calls[0][0].data;
    expect(data.sourceIpHash).toBe(hmac(ip));
    expect(data.sourceIpHash).not.toBe(ip);
    expect(data.sourceIpHash).not.toContain(ip);
  });

  it("coalesces an absent fromBrand to null", async () => {
    await submitInquiry(
      "katie",
      { ...validInput, fromBrand: undefined },
      "1.2.3.4",
    );
    const data = mockPrisma.creatorInquiry.create.mock.calls[0][0].data;
    expect(data.fromBrand).toBeNull();
  });

  it("fires createNotification to the creator with type MARKETPLACE_INQUIRY and only the sender NAME (no message body)", async () => {
    await submitInquiry("katie", validInput, "1.2.3.4");
    expect(mockCreateNotification).toHaveBeenCalledTimes(1);
    const arg = mockCreateNotification.mock.calls[0][0];
    expect(arg.userId).toBe("creator-1");
    expect(arg.type).toBe("MARKETPLACE_INQUIRY");
    // The sender NAME may appear; the message body must NOT leak anywhere.
    expect(arg.title).not.toContain(validInput.message);
    expect(arg.body).not.toContain(validInput.message);
    expect(arg.body).toContain(validInput.fromName);
    expect(arg.body).toContain("portfolio");
    expect(arg.body).not.toContain("marketplace profile");
  });

  it("does NOT leak the message body through ANY notification field", async () => {
    await submitInquiry("katie", validInput, "1.2.3.4");
    const arg = mockCreateNotification.mock.calls[0][0];
    const serialized = JSON.stringify(arg);
    expect(serialized).not.toContain(validInput.message);
  });

  it("still succeeds (and does not throw) when the notification rejects", async () => {
    mockCreateNotification.mockRejectedValue(new Error("notify boom"));
    const r = await submitInquiry("katie", validInput, "1.2.3.4");
    expect(r).toEqual({ ok: true, id: "inq-1" });
  });

  it("does not await the notification (fire-and-forget) — create result returns regardless", async () => {
    // A notification that never resolves must not block the submit result.
    mockCreateNotification.mockReturnValue(new Promise(() => {}));
    const r = await submitInquiry("katie", validInput, "1.2.3.4");
    expect(r).toEqual({ ok: true, id: "inq-1" });
  });
});

// ─── listCreatorInquiries ─────────────────────────────────────────────────────

function dbRow(over: Record<string, unknown> = {}) {
  return {
    id: "inq-1",
    fromName: "Jane",
    fromEmail: "jane@brand.com",
    fromBrand: "Acme",
    message: "Hello there, let us work together.",
    status: "NEW",
    createdAt: new Date("2026-06-01T12:00:00Z"),
    ...over,
  };
}

describe("listCreatorInquiries", () => {
  beforeEach(() => {
    mockPrisma.creatorInquiry.findMany.mockResolvedValue([dbRow()]);
  });

  it("scopes the read to the creatorId", async () => {
    await listCreatorInquiries("creator-1");
    const where = mockPrisma.creatorInquiry.findMany.mock.calls[0][0].where;
    expect(where.creatorId).toBe("creator-1");
  });

  it("default (no status) filters to {in:[NEW,READ]}", async () => {
    await listCreatorInquiries("creator-1");
    const where = mockPrisma.creatorInquiry.findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ in: ["NEW", "READ"] });
  });

  it("an explicit status narrows to exactly that status", async () => {
    await listCreatorInquiries("creator-1", "ARCHIVED");
    const where = mockPrisma.creatorInquiry.findMany.mock.calls[0][0].where;
    expect(where.status).toBe("ARCHIVED");
  });

  it("orders newest-first (createdAt desc)", async () => {
    await listCreatorInquiries("creator-1");
    const orderBy = mockPrisma.creatorInquiry.findMany.mock.calls[0][0].orderBy;
    expect(orderBy).toEqual({ createdAt: "desc" });
  });

  it("maps the Date createdAt to an ISO string in the DTO", async () => {
    const out = await listCreatorInquiries("creator-1");
    expect(out[0].createdAt).toBe("2026-06-01T12:00:00.000Z");
    expect(typeof out[0].createdAt).toBe("string");
  });

  it("never returns the sourceIpHash (it isn't even selected)", async () => {
    // Simulate a row that (defensively) carries a hash — the DTO must drop it.
    mockPrisma.creatorInquiry.findMany.mockResolvedValue([
      dbRow({ sourceIpHash: "leaky-hash" }),
    ]);
    const out = await listCreatorInquiries("creator-1");
    expect(out[0]).not.toHaveProperty("sourceIpHash");
    expect(JSON.stringify(out[0])).not.toContain("leaky-hash");
    // And the prisma select must not request it.
    const select = mockPrisma.creatorInquiry.findMany.mock.calls[0][0].select;
    expect(select.sourceIpHash).toBeUndefined();
  });

  it("returns an empty list when the creator has no inquiries", async () => {
    mockPrisma.creatorInquiry.findMany.mockResolvedValue([]);
    const out = await listCreatorInquiries("creator-1");
    expect(out).toEqual([]);
  });

  it("caps the read at 200 rows (take)", async () => {
    await listCreatorInquiries("creator-1");
    const take = mockPrisma.creatorInquiry.findMany.mock.calls[0][0].take;
    expect(take).toBe(200);
  });
});

// ─── countNewInquiries ────────────────────────────────────────────────────────

describe("countNewInquiries", () => {
  it("counts NEW inquiries scoped to the creatorId", async () => {
    mockPrisma.creatorInquiry.count.mockResolvedValue(3);
    const n = await countNewInquiries("creator-1");
    expect(n).toBe(3);
    const where = mockPrisma.creatorInquiry.count.mock.calls[0][0].where;
    expect(where).toEqual({ creatorId: "creator-1", status: "NEW" });
  });
});

// ─── updateInquiryStatus · IDOR-safe ──────────────────────────────────────────

describe("updateInquiryStatus", () => {
  it("scopes the write via updateMany where {id, creatorId} (no IDOR)", async () => {
    mockPrisma.creatorInquiry.updateMany.mockResolvedValue({ count: 1 });
    await updateInquiryStatus("creator-1", "inq-1", "READ");
    const args = mockPrisma.creatorInquiry.updateMany.mock.calls[0][0];
    expect(args.where).toEqual({ id: "inq-1", creatorId: "creator-1" });
    expect(args.data).toEqual({ status: "READ" });
  });

  it("returns true when a row was matched (count > 0)", async () => {
    mockPrisma.creatorInquiry.updateMany.mockResolvedValue({ count: 1 });
    expect(await updateInquiryStatus("creator-1", "inq-1", "READ")).toBe(true);
  });

  it("returns false when nothing matched (wrong owner or missing id)", async () => {
    mockPrisma.creatorInquiry.updateMany.mockResolvedValue({ count: 0 });
    expect(await updateInquiryStatus("creator-1", "inq-x", "READ")).toBe(false);
  });
});

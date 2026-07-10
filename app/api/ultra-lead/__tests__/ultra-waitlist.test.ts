/**
 * Tests for POST /api/ultra-lead — the "Apply for Ultra" capture endpoint.
 *
 * Owner 2026-07-03: qualified applicants no longer get a Calendly booking link;
 * they are added to the Ultra WAITLIST (UltraWaitlist, deduped by email) and the
 * response carries { qualified, waitlisted } with NO redirectUrl. These tests
 * are deliberately adversarial:
 *   - a qualified applicant is upserted onto the waitlist with a LOWERCASED email
 *     and the response must NOT leak a Calendly URL / redirectUrl
 *   - an UNqualified applicant is never written to the waitlist
 *   - a logged-in applicant's REAL campaign count (0) overrides an inflated
 *     form `deals` value, so they do NOT qualify (and aren't waitlisted)
 *   - malformed input is rejected before any DB write
 *   - a waitlist DB error is swallowed (UltraLead is the durable source of truth)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const store = vi.hoisted(() => ({
  session: null as null | { user?: { id?: string } },
  campaignCount: 0,
  waitlistThrows: false,
}));

const mockLeadCreate = vi.fn(async (..._a: unknown[]) => ({}));
const mockWaitlistUpsert = vi.fn(async (..._a: unknown[]) => {
  if (store.waitlistThrows) throw new Error("db down");
  return {};
});
const mockCampaignCount = vi.fn(async (..._a: unknown[]) => store.campaignCount);
const mockResendSync = vi.fn(async (..._a: unknown[]) => ({ synced: true }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    ultraLead: { create: (...a: unknown[]) => mockLeadCreate(...a) },
    ultraWaitlist: { upsert: (...a: unknown[]) => mockWaitlistUpsert(...a) },
    campaign: { count: (...a: unknown[]) => mockCampaignCount(...a) },
  },
}));

vi.mock("next-auth", () => ({
  getServerSession: async () => store.session,
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));

vi.mock("@/lib/email/resend-waitlist", () => ({
  syncUltraWaitlistToResend: (...a: unknown[]) => mockResendSync(...a),
}));

import { POST } from "../route";

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/ultra-lead", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const QUALIFIED = {
  email: "Big@Creator.COM",
  monthlyRevenue: 9000,
  deals: 3,
  videosPerDay: 8,
};

beforeEach(() => {
  vi.clearAllMocks();
  store.session = null;
  store.campaignCount = 0;
  store.waitlistThrows = false;
  mockResendSync.mockResolvedValue({ synced: true });
});

describe("ultra-lead → waitlist", () => {
  it("qualified anonymous applicant is waitlisted (lowercased email) and NO Calendly url leaks", async () => {
    const res = await POST(req(QUALIFIED));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual({ qualified: true, waitlisted: true });
    // The Calendly redirect is intentionally gone.
    expect(data).not.toHaveProperty("redirectUrl");
    expect(JSON.stringify(data).toLowerCase()).not.toContain("calendly");

    // Lead captured once, waitlist upserted once with a normalized email.
    expect(mockLeadCreate).toHaveBeenCalledTimes(1);
    expect(mockWaitlistUpsert).toHaveBeenCalledTimes(1);
    const arg = mockWaitlistUpsert.mock.calls[0][0] as {
      where: { email: string };
      create: { email: string; userId: string | null };
      update: Record<string, unknown>;
    };
    expect(arg.where.email).toBe("big@creator.com");
    expect(arg.create.email).toBe("big@creator.com");
    expect(arg.create.userId).toBeNull();
    // Anonymous → nothing to update.
    expect(arg.update).toEqual({});
  });

  it("UNqualified applicant (revenue below threshold) is NEVER waitlisted", async () => {
    const res = await POST(req({ ...QUALIFIED, monthlyRevenue: 4000 }));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual({ qualified: false, waitlisted: false });
    expect(mockLeadCreate).toHaveBeenCalledTimes(1); // still captured as a lead
    expect(mockWaitlistUpsert).not.toHaveBeenCalled();
    // And qualified=false is persisted on the lead row.
    const leadArg = mockLeadCreate.mock.calls[0][0] as { data: { qualified: boolean } };
    expect(leadArg.data.qualified).toBe(false);
  });

  it("videosPerDay below 5 disqualifies even with high revenue + deals", async () => {
    const res = await POST(req({ ...QUALIFIED, videosPerDay: 4 }));
    const data = await res.json();
    expect(data).toEqual({ qualified: false, waitlisted: false });
    expect(mockWaitlistUpsert).not.toHaveBeenCalled();
  });

  it("logged-in applicant's REAL campaign count (0) overrides an inflated form `deals` → not qualified", async () => {
    store.session = { user: { id: "user_1" } };
    store.campaignCount = 0; // they actually have zero live campaigns

    // Form claims 50 deals, but the server ignores it for logged-in users.
    const res = await POST(req({ ...QUALIFIED, deals: 50 }));
    const data = await res.json();

    expect(mockCampaignCount).toHaveBeenCalledTimes(1);
    const countArg = mockCampaignCount.mock.calls[0][0] as {
      where: { userId: string; archivedAt: null };
    };
    expect(countArg.where.userId).toBe("user_1");
    expect(data).toEqual({ qualified: false, waitlisted: false });
    expect(mockWaitlistUpsert).not.toHaveBeenCalled();
  });

  it("logged-in qualified applicant stamps userId on the waitlist row", async () => {
    store.session = { user: { id: "user_9" } };
    store.campaignCount = 2;

    const res = await POST(req({ ...QUALIFIED, deals: 0 }));
    const data = await res.json();

    expect(data).toEqual({ qualified: true, waitlisted: true });
    const arg = mockWaitlistUpsert.mock.calls[0][0] as {
      create: { userId: string | null };
      update: { userId?: string };
    };
    expect(arg.create.userId).toBe("user_9");
    expect(arg.update).toEqual({ userId: "user_9" });
  });

  it("rejects malformed input (bad email) with 400 and writes nothing", async () => {
    const res = await POST(req({ ...QUALIFIED, email: "not-an-email" }));
    expect(res.status).toBe(400);
    expect(mockLeadCreate).not.toHaveBeenCalled();
    expect(mockWaitlistUpsert).not.toHaveBeenCalled();
  });

  it("rejects unknown extra fields (strict schema) with 400", async () => {
    const res = await POST(req({ ...QUALIFIED, plan: "MAX" }));
    expect(res.status).toBe(400);
    expect(mockLeadCreate).not.toHaveBeenCalled();
  });

  it("rejects a non-JSON body with 400 before touching the DB", async () => {
    const res = await POST(req("}{ not json"));
    expect(res.status).toBe(400);
    expect(mockLeadCreate).not.toHaveBeenCalled();
    expect(mockWaitlistUpsert).not.toHaveBeenCalled();
  });

  it("swallows a waitlist DB error but still records the lead (waitlisted=false)", async () => {
    store.waitlistThrows = true;
    const res = await POST(req(QUALIFIED));
    const data = await res.json();

    // Request still succeeds — UltraLead is the durable capture.
    expect(res.status).toBe(200);
    expect(mockLeadCreate).toHaveBeenCalledTimes(1);
    expect(mockWaitlistUpsert).toHaveBeenCalledTimes(1);
    expect(data).toEqual({ qualified: true, waitlisted: false });
  });

  it("qualified waitlist syncs email to Resend segment (best-effort)", async () => {
    const res = await POST(req(QUALIFIED));
    const data = await res.json();
    expect(data.waitlisted).toBe(true);
    expect(mockResendSync).toHaveBeenCalledTimes(1);
    expect(mockResendSync.mock.calls[0][0]).toEqual({
      email: "big@creator.com",
      userId: null,
    });
  });

  it("does NOT sync to Resend when unqualified", async () => {
    await POST(req({ ...QUALIFIED, monthlyRevenue: 100 }));
    expect(mockResendSync).not.toHaveBeenCalled();
  });

  it("does NOT sync to Resend when waitlist DB upsert fails", async () => {
    store.waitlistThrows = true;
    await POST(req(QUALIFIED));
    expect(mockResendSync).not.toHaveBeenCalled();
  });
});

/**
 * Fix #23: the create-retry loop in POST /api/portfolio/submit treated EVERY
 * P2002 as the slug-allocation race it exists to retry. But
 * `PortfolioAsset.storagePath` is ALSO `@unique` (prisma/schema.prisma:4634),
 * and a storagePath collision is deterministic — retrying can never fix it,
 * so the old code burned all 5 attempts before falling through to a generic
 * 500. These tests pin the fix: a slug/subdomain collision still retries
 * (and still exhausts to the existing generic-500 behavior when genuinely
 * unresolvable), while a storagePath collision short-circuits immediately to
 * a 409 with an actionable message and does NOT burn the retry budget.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const portfolioCreateMock = vi.fn();
const jobCreateMock = vi.fn();
const jobUpdateMock = vi.fn();
const getServerSessionMock = vi.fn();
const allocateSlugMock = vi.fn();

vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => getServerSessionMock(...args),
}));

vi.mock("@/lib/auth", () => ({ authOptions: {} }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        portfolio: { create: (args: unknown) => portfolioCreateMock(args) },
        portfolioJob: { create: (args: unknown) => jobCreateMock(args) },
      }),
    portfolioJob: { update: (args: unknown) => jobUpdateMock(args) },
    connectedAccount: { findMany: vi.fn(async () => []) },
  },
}));

vi.mock("@/lib/rate-limit", () => ({ getClientIp: () => "127.0.0.1" }));
vi.mock("@/lib/portfolio/rate-limit", () => ({
  limitSubmitByIp: vi.fn(async () => ({ allowed: true })),
  limitSubmitByEmail: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/lib/portfolio/slug", () => ({
  allocateSlug: (...a: unknown[]) => allocateSlugMock(...a),
}));
vi.mock("@/lib/portfolio/magic-link", () => ({
  createMagicLink: vi.fn(async () => ({ rawToken: "tok" })),
  buildStatusUrl: vi.fn(() => "https://rippleugc.com/status?token=tok"),
}));
vi.mock("@/lib/portfolio/email", () => ({
  sendMagicLinkEmail: vi.fn(async () => undefined),
}));
vi.mock("@/lib/portfolio/queue", () => ({
  enqueuePortfolioJob: vi.fn(async () => "bull-1"),
}));
vi.mock("@/lib/portfolio/vercel", () => ({
  subdomainFor: (slug: string) => `${slug}.rippleugc.com`,
}));
vi.mock("@/lib/portfolio/brand-ingest", () => ({
  ingestSubmittedBrands: vi.fn(async () => undefined),
}));
vi.mock("@/lib/portfolio/settings", () => ({
  getPortfolioSettings: vi.fn(async () => ({
    generationEnabled: true,
    defaultRegenLimit: 5,
  })),
}));

import { POST } from "@/app/api/portfolio/submit/route";

const BASE_FORM = {
  email: "ava@example.com",
  displayName: "Ava",
  preferredSlug: "ava",
  niches: ["beauty"],
  handles: [{ platform: "TIKTOK", handle: "@ava" }],
};

function makeReq(body: unknown) {
  return new NextRequest("https://rippleugc.com/api/portfolio/submit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** A Prisma P2002 shaped like the real client's KnownRequestError-ish duck type. */
function p2002(target: string[] | string): Error & { code: string; meta: { target: unknown } } {
  return Object.assign(new Error("Unique constraint failed on the fields"), {
    code: "P2002",
    meta: { target },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  getServerSessionMock.mockResolvedValue(null);
  allocateSlugMock.mockImplementation(async (preferred: string) => preferred);
  portfolioCreateMock.mockImplementation((args: { data: unknown }) =>
    Promise.resolve({ id: "pf1", ...(args.data as object) }),
  );
  jobCreateMock.mockResolvedValue({ id: "job1" });
  jobUpdateMock.mockResolvedValue({});
});

describe("POST /api/portfolio/submit — P2002 discrimination (fix #23)", () => {
  it("short-circuits to a 409 immediately on a storagePath collision (array-shaped meta.target) — does not burn the slug-retry budget", async () => {
    portfolioCreateMock.mockRejectedValueOnce(p2002(["storagePath"]));

    const res = await POST(makeReq(BASE_FORM));

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(typeof body.error).toBe("string");
    expect(body.error.length).toBeGreaterThan(0);
    // Never retried — the SAME asset would collide again on every attempt.
    expect(portfolioCreateMock).toHaveBeenCalledTimes(1);
    expect(allocateSlugMock).toHaveBeenCalledTimes(1);
  });

  it("short-circuits to a 409 on a storagePath collision (string-shaped index-name meta.target)", async () => {
    portfolioCreateMock.mockRejectedValueOnce(
      p2002("PortfolioAsset_storagePath_key"),
    );

    const res = await POST(makeReq(BASE_FORM));

    expect(res.status).toBe(409);
    expect(portfolioCreateMock).toHaveBeenCalledTimes(1);
  });

  it("still retries on a slug collision and succeeds once a fresh slug is free", async () => {
    portfolioCreateMock
      .mockRejectedValueOnce(p2002(["slug"]))
      .mockResolvedValueOnce({ id: "pf1" });

    const res = await POST(makeReq(BASE_FORM));

    expect(res.status).toBe(200);
    expect(portfolioCreateMock).toHaveBeenCalledTimes(2);
    expect(allocateSlugMock).toHaveBeenCalledTimes(2);
  });

  it("still retries on a subdomain collision (derived 1:1 from slug — same race)", async () => {
    portfolioCreateMock
      .mockRejectedValueOnce(p2002(["subdomain"]))
      .mockResolvedValueOnce({ id: "pf1" });

    const res = await POST(makeReq(BASE_FORM));

    expect(res.status).toBe(200);
    expect(portfolioCreateMock).toHaveBeenCalledTimes(2);
  });

  it("exhausts all 5 slug-retry attempts and still falls through to the existing generic 500 (unchanged behavior)", async () => {
    portfolioCreateMock.mockRejectedValue(p2002(["slug"]));

    const res = await POST(makeReq(BASE_FORM));

    expect(res.status).toBe(500);
    expect(portfolioCreateMock).toHaveBeenCalledTimes(5);
  });
});

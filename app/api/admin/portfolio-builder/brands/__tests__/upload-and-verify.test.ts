/**
 * Task #131 — the brand-logo upload path.
 *
 *  1. `POST .../brands/upload-url` now binds `sizeBytes` into the S3
 *     signature (previously only validated against MAX_SIZE and discarded).
 *  2. `POST .../brands` (create) now re-verifies `logoPath` via `headObject`
 *     before trusting it — ownership prefix check FIRST, then a real
 *     `ContentType`/`ContentLength` check — instead of persisting whatever
 *     string the request body sent.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireAdminMock = vi.fn();
const createSignedUploadUrlMock = vi.fn();
const headObjectMock = vi.fn();
const findFirstMock = vi.fn();
const createMock = vi.fn();

vi.mock("@/lib/admin-auth", () => ({ requireAdmin: () => requireAdminMock() }));
vi.mock("@/lib/storage", () => ({
  createSignedUploadUrl: (...args: unknown[]) => createSignedUploadUrlMock(...args),
  headObject: (...args: unknown[]) => headObjectMock(...args),
  getPublicUrl: (p: string) => `https://cdn.example/${p}`,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    portfolioBrand: {
      findFirst: (...args: unknown[]) => findFirstMock(...args),
      create: (...args: unknown[]) => createMock(...args),
      findMany: vi.fn(async () => []),
    },
  },
}));
vi.mock("@/lib/portfolio/slug", () => ({
  normalizeSlug: (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
}));

import { POST as uploadUrlPost } from "@/app/api/admin/portfolio-builder/brands/upload-url/route";
import { POST as brandsPost } from "@/app/api/admin/portfolio-builder/brands/route";

function req(url: string, body: unknown) {
  return new NextRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin1", error: null });
  createSignedUploadUrlMock.mockResolvedValue("https://s3.example/signed-put");
  findFirstMock.mockResolvedValue(null);
  createMock.mockImplementation((args: { data: unknown }) =>
    Promise.resolve({ id: "b1", ...(args.data as object) }),
  );
});

describe("POST /api/admin/portfolio-builder/brands/upload-url", () => {
  it("binds the declared sizeBytes into the signature", async () => {
    const res = await uploadUrlPost(
      req("https://rippleugc.com/api/admin/portfolio-builder/brands/upload-url", {
        contentType: "image/png",
        sizeBytes: 2_000_000,
      }),
    );
    expect(res.status).toBe(200);
    const [, contentType, contentLength] = createSignedUploadUrlMock.mock.calls[0];
    expect(contentType).toBe("image/png");
    expect(contentLength).toBe(2_000_000);
  });

  it("rejects over the 5 MB cap before signing", async () => {
    const res = await uploadUrlPost(
      req("https://rippleugc.com/api/admin/portfolio-builder/brands/upload-url", {
        contentType: "image/png",
        sizeBytes: 6 * 1024 * 1024,
      }),
    );
    expect(res.status).toBe(413);
    expect(createSignedUploadUrlMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/portfolio-builder/brands — head-verify + ownership", () => {
  const BODY = { name: "Acme", logoPath: "portfolio-assets/brand-logos/abcasset0000000000000000.png" };

  it("refuses a logoPath outside the brand-logos prefix WITHOUT calling headObject", async () => {
    const res = await brandsPost(
      req("https://rippleugc.com/api/admin/portfolio-builder/brands", {
        name: "Acme",
        logoPath: "portfolio-assets/some-other-thing/x.png",
      }),
    );
    expect(res.status).toBe(400);
    expect(headObjectMock).not.toHaveBeenCalled();
    expect(createMock).not.toHaveBeenCalled();
  });

  it("rejects when the object doesn't actually exist in S3", async () => {
    headObjectMock.mockResolvedValue(null);
    const res = await brandsPost(
      req("https://rippleugc.com/api/admin/portfolio-builder/brands", BODY),
    );
    expect(res.status).toBe(400);
    expect(createMock).not.toHaveBeenCalled();
  });

  it("rejects when the real S3 contentType is not in the allowlist", async () => {
    headObjectMock.mockResolvedValue({ contentLength: 1000, contentType: "application/pdf" });
    const res = await brandsPost(
      req("https://rippleugc.com/api/admin/portfolio-builder/brands", BODY),
    );
    expect(res.status).toBe(415);
    expect(createMock).not.toHaveBeenCalled();
  });

  it("rejects when the real S3 size exceeds the 5 MB cap", async () => {
    headObjectMock.mockResolvedValue({
      contentLength: 6 * 1024 * 1024,
      contentType: "image/png",
    });
    const res = await brandsPost(
      req("https://rippleugc.com/api/admin/portfolio-builder/brands", BODY),
    );
    expect(res.status).toBe(413);
    expect(createMock).not.toHaveBeenCalled();
  });

  it("creates the brand when headObject confirms a real, allowlisted, in-cap object", async () => {
    headObjectMock.mockResolvedValue({ contentLength: 1000, contentType: "image/png" });
    const res = await brandsPost(
      req("https://rippleugc.com/api/admin/portfolio-builder/brands", BODY),
    );
    expect(res.status).toBe(200);
    expect(createMock).toHaveBeenCalledTimes(1);
  });
});

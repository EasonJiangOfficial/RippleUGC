/**
 * GET/POST /api/org/resources and POST /api/org/resources/upload-url.
 *
 * There was previously NO test file anywhere under app/api/org/resources —
 * 7 route methods, zero coverage, while 11 sibling app/api/org/* routes each
 * had one. Contract pinned here:
 *  - requireOrgLeader's error is propagated and NO query runs;
 *  - orgId is ALWAYS session-resolved — a client can never supply it, and the
 *    presigned key is always under org-resources/{sessionOrgId}/;
 *  - a non-JSON, non-multipart POST body is a 400, not a 500 (fix 6);
 *  - files upload via presigned PUT, so the ~4.5MB Vercel body cap no longer
 *    bounds them (fix 1), and no DB row appears unless the bytes landed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireOrgLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireOrgLeader: (...args: unknown[]) => mockRequireOrgLeader(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  orgResourceFolder: { findFirst: vi.fn(), findMany: vi.fn() },
  orgResource: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
  lessonOrgResource: { count: vi.fn() },
  roadmapStepOrgResource: { count: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
}));

const mockStorage = vi.hoisted(() => ({
  createSignedDownloadUrl: vi.fn(),
  createSignedUploadUrl: vi.fn(),
  deleteStorageObject: vi.fn(),
  deleteStorageObjects: vi.fn(),
  headObject: vi.fn(),
  uploadBuffer: vi.fn(),
}));
vi.mock("@/lib/storage", () => mockStorage);

import { GET, POST } from "@/app/api/org/resources/route";
import { POST as UPLOAD_URL } from "@/app/api/org/resources/upload-url/route";

const ORG = "org-A";

function stubLeader() {
  mockRequireOrgLeader.mockResolvedValue({
    userId: "u1",
    orgId: ORG,
    orgName: "Acme",
    orgType: "COMMUNITY",
    teamRole: "OWNER",
    roadmapEnabled: true,
    error: null,
  });
}

function stubLeaderError(status: number) {
  mockRequireOrgLeader.mockResolvedValue({
    userId: null,
    orgId: null,
    error: NextResponse.json({ error: "nope" }, { status }),
  });
}

function jsonReq(body: unknown, url = "http://localhost/api/org/resources") {
  return new NextRequest(url, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  stubLeader();
  mockStorage.createSignedUploadUrl.mockResolvedValue("https://s3.example/signed-put");
  mockStorage.createSignedDownloadUrl.mockResolvedValue("https://s3.example/signed-get");
  mockStorage.deleteStorageObjects.mockResolvedValue({ deleted: 0, errors: [] });
  mockPrisma.orgResourceFolder.findMany.mockResolvedValue([]);
  mockPrisma.orgResource.findMany.mockResolvedValue([]);
  mockPrisma.lessonOrgResource.count.mockResolvedValue(0);
  mockPrisma.roadmapStepOrgResource.count.mockResolvedValue(0);
});

describe("GET /api/org/resources", () => {
  it("propagates the auth error and runs no query", async () => {
    stubLeaderError(403);
    const res = await GET(new NextRequest("http://localhost/api/org/resources"));
    expect(res.status).toBe(403);
    expect(mockPrisma.orgResource.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.orgResourceFolder.findMany).not.toHaveBeenCalled();
  });

  it("lists the root folder scoped to the session org", async () => {
    const res = await GET(new NextRequest("http://localhost/api/org/resources"));
    expect(res.status).toBe(200);
    expect(mockPrisma.orgResourceFolder.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: ORG, parentId: null } }),
    );
    expect(mockPrisma.orgResource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: ORG, folderId: null } }),
    );
  });

  it("404s a folderId belonging to another org", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue(null);
    const res = await GET(
      new NextRequest("http://localhost/api/org/resources?folderId=f-other"),
    );
    expect(res.status).toBe(404);
  });

  it("all=1 returns the flat catalog scoped by brandId", async () => {
    const res = await GET(
      new NextRequest("http://localhost/api/org/resources?all=1"),
    );
    expect(res.status).toBe(200);
    expect(mockPrisma.orgResource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { brandId: ORG } }),
    );
  });
});

describe("POST /api/org/resources — body handling (fix 6)", () => {
  it("returns 400, not 500, for a text/plain body", async () => {
    const req = new NextRequest("http://localhost/api/org/resources", {
      method: "POST",
      body: "hello",
      headers: { "Content-Type": "text/plain" },
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: expect.stringMatching(/json/i),
    });
  });

  it("returns 400 for a multipart body (uploads are presigned now)", async () => {
    const form = new FormData();
    form.set("title", "x");
    const req = new NextRequest("http://localhost/api/org/resources", {
      method: "POST",
      body: form,
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it("returns 400 for a malformed JSON body", async () => {
    const req = new NextRequest("http://localhost/api/org/resources", {
      method: "POST",
      body: "{not json",
      headers: { "Content-Type": "application/json" },
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });
});

describe("POST /api/org/resources — LINK creation", () => {
  it("creates a link scoped to the session org", async () => {
    mockPrisma.orgResource.create.mockResolvedValue({
      id: "r1",
      brandId: ORG,
      folderId: null,
      kind: "LINK",
      title: "Guide",
      url: "https://example.com",
      storagePath: null,
      mimeType: null,
      sizeBytes: null,
      filename: null,
      sortOrder: 0,
      createdById: "u1",
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });
    const res = await POST(
      jsonReq({ title: "Guide", url: "https://example.com" }),
    );
    expect(res.status).toBe(201);
    const created = mockPrisma.orgResource.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(created.data).toMatchObject({ brandId: ORG, kind: "LINK" });
  });

  it("rejects a non-http url", async () => {
    const res = await POST(jsonReq({ title: "x", url: "ftp://example.com" }));
    expect(res.status).toBe(400);
    expect(mockPrisma.orgResource.create).not.toHaveBeenCalled();
  });

  it("rejects an empty title", async () => {
    const res = await POST(jsonReq({ title: "  ", url: "https://example.com" }));
    expect(res.status).toBe(400);
  });
});

describe("POST /api/org/resources/upload-url (fix 1)", () => {
  it("propagates the auth error and mints nothing", async () => {
    stubLeaderError(401);
    const res = await UPLOAD_URL(
      jsonReq(
        { filename: "a.pdf", contentType: "application/pdf", sizeBytes: 10 },
        "http://localhost/api/org/resources/upload-url",
      ),
    );
    expect(res.status).toBe(401);
    expect(mockStorage.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("mints a presigned PUT for a 12MB PDF — well past the ~4.5MB proxy cap", async () => {
    const res = await UPLOAD_URL(
      jsonReq(
        {
          filename: "deck.pdf",
          contentType: "application/pdf",
          sizeBytes: 12 * 1024 * 1024,
        },
        "http://localhost/api/org/resources/upload-url",
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { uploadUrl: string; storagePath: string };
    expect(body.uploadUrl).toBe("https://s3.example/signed-put");
    expect(body.storagePath.startsWith(`org-resources/${ORG}/`)).toBe(true);
  });

  it("keys the object under the SESSION org, ignoring any client-supplied org", async () => {
    const res = await UPLOAD_URL(
      jsonReq(
        {
          filename: "deck.pdf",
          contentType: "application/pdf",
          sizeBytes: 100,
          orgId: "org-VICTIM",
          brandId: "org-VICTIM",
          storagePath: "org-resources/org-VICTIM/x/y.pdf",
        },
        "http://localhost/api/org/resources/upload-url",
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { storagePath: string };
    expect(body.storagePath.startsWith(`org-resources/${ORG}/`)).toBe(true);
    expect(body.storagePath).not.toContain("org-VICTIM");
  });

  it("rejects a disallowed MIME type", async () => {
    const res = await UPLOAD_URL(
      jsonReq(
        { filename: "x.zip", contentType: "application/zip", sizeBytes: 10 },
        "http://localhost/api/org/resources/upload-url",
      ),
    );
    expect(res.status).toBe(400);
    expect(mockStorage.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("rejects an oversized declared size with 413", async () => {
    const res = await UPLOAD_URL(
      jsonReq(
        {
          filename: "x.pdf",
          contentType: "application/pdf",
          sizeBytes: 200 * 1024 * 1024,
        },
        "http://localhost/api/org/resources/upload-url",
      ),
    );
    expect(res.status).toBe(413);
  });

  it("404s a folderId owned by another org", async () => {
    mockPrisma.orgResourceFolder.findFirst.mockResolvedValue(null);
    const res = await UPLOAD_URL(
      jsonReq(
        {
          filename: "x.pdf",
          contentType: "application/pdf",
          sizeBytes: 10,
          folderId: "f-other",
        },
        "http://localhost/api/org/resources/upload-url",
      ),
    );
    expect(res.status).toBe(404);
    expect(mockStorage.createSignedUploadUrl).not.toHaveBeenCalled();
  });
});

describe("POST /api/org/resources — confirming an upload (fix 1 / fix 5)", () => {
  function confirmBody(over: Record<string, unknown> = {}) {
    return {
      storagePath: `org-resources/${ORG}/abc/deck.pdf`,
      title: "Brand deck",
      ...over,
    };
  }

  beforeEach(() => {
    mockStorage.headObject.mockResolvedValue({
      contentLength: 12 * 1024 * 1024,
      contentType: "application/pdf",
    });
    mockPrisma.orgResource.create.mockImplementation(
      (args: { data: Record<string, unknown> }) =>
        Promise.resolve({
          url: null,
          sortOrder: 0,
          createdAt: new Date(0),
          updatedAt: new Date(0),
          ...args.data,
        }),
    );
  });

  it("records the row after verifying the bytes landed", async () => {
    const res = await POST(jsonReq(confirmBody()));
    expect(res.status).toBe(201);
    expect(mockStorage.headObject).toHaveBeenCalledWith(
      `org-resources/${ORG}/abc/deck.pdf`,
    );
    const created = mockPrisma.orgResource.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(created.data).toMatchObject({
      brandId: ORG,
      kind: "PDF",
      title: "Brand deck",
    });
  });

  it("404s when the browser never completed the PUT — no dangling row", async () => {
    mockStorage.headObject.mockResolvedValue(null);
    const res = await POST(jsonReq(confirmBody()));
    expect(res.status).toBe(404);
    expect(mockPrisma.orgResource.create).not.toHaveBeenCalled();
  });

  it("403s a storagePath outside the session org's prefix", async () => {
    const res = await POST(
      jsonReq(confirmBody({ storagePath: "org-resources/org-VICTIM/a/b.pdf" })),
    );
    expect(res.status).toBe(403);
    expect(mockPrisma.orgResource.create).not.toHaveBeenCalled();
    expect(mockStorage.headObject).not.toHaveBeenCalled();
  });

  it("403s a traversal attempt in the key", async () => {
    const res = await POST(
      jsonReq(
        confirmBody({ storagePath: `org-resources/${ORG}/../org-VICTIM/b.pdf` }),
      ),
    );
    expect(res.status).toBe(403);
    expect(mockPrisma.orgResource.create).not.toHaveBeenCalled();
  });

  // Fix 5 — the multipart path enforced NO title bound at all.
  it("400s an empty title instead of storing an invisible row", async () => {
    const res = await POST(jsonReq(confirmBody({ title: "   " })));
    expect(res.status).toBe(400);
    expect(mockPrisma.orgResource.create).not.toHaveBeenCalled();
  });

  it("400s a 500KB title", async () => {
    const res = await POST(
      jsonReq(confirmBody({ title: "a".repeat(500 * 1024) })),
    );
    expect(res.status).toBe(400);
    expect(mockPrisma.orgResource.create).not.toHaveBeenCalled();
  });

  it("413s when the real object exceeds the cap for its kind", async () => {
    mockStorage.headObject.mockResolvedValue({
      contentLength: 200 * 1024 * 1024,
      contentType: "application/pdf",
    });
    const res = await POST(jsonReq(confirmBody()));
    expect(res.status).toBe(413);
    expect(mockPrisma.orgResource.create).not.toHaveBeenCalled();
  });

  it("400s when the stored object's MIME is not allowlisted", async () => {
    mockStorage.headObject.mockResolvedValue({
      contentLength: 100,
      contentType: "text/html",
    });
    const res = await POST(jsonReq(confirmBody()));
    expect(res.status).toBe(400);
    expect(mockPrisma.orgResource.create).not.toHaveBeenCalled();
  });

  it("accepts a 400MB video — the 500MB constant is live now, not dead code", async () => {
    mockStorage.headObject.mockResolvedValue({
      contentLength: 400 * 1024 * 1024,
      contentType: "video/mp4",
    });
    const res = await POST(
      jsonReq(confirmBody({ storagePath: `org-resources/${ORG}/abc/clip.mp4` })),
    );
    expect(res.status).toBe(201);
  });
});

/**
 * Resources are ADMIN-SET: a confined staff seat READS, never WRITES.
 *
 * Owner, 2026-08-26: *"for editor resources they should be set by an admin, the
 * editor themselves shouldn't be able to set resources"* … *"only view them and
 * download stuff"*. This narrows the 2026-08-19 staff widening, which admitted
 * a VA / EDITOR / HEAD_EDITOR seat to "read AND add".
 *
 * VISIBILITY IS NOT AUTHORIZATION. /editor/resources renders the library with
 * no New folder / Add link / Upload controls, but the routes behind those
 * controls stayed reachable — the edge gate in middleware.ts deliberately
 * allowlists `/api/org/resources` for a staff seat, and every handler passed
 * `allowStaff: true`. A hand-rolled fetch was all it took. So the refusal is
 * asserted HERE, at the route, on every write verb.
 *
 * The seat is the one `requireOrgLeader({ allowStaff: true })` hands back for
 * VA / EDITOR / HEAD_EDITOR: `teamRole === "STAFF"` (lib/org/staff-content-access.ts).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { STAFF_TEAM_ROLE } from "@/lib/org/staff-content-access";

const mockRequireOrgLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireOrgLeader: (...args: unknown[]) => mockRequireOrgLeader(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  orgResourceFolder: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  orgResource: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
  },
  lessonOrgResource: { count: vi.fn() },
  roadmapStepOrgResource: { count: vi.fn() },
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockNavGuard = vi.hoisted(() => ({
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/org/nav-feature-guard", () => mockNavGuard);

const mockStorage = vi.hoisted(() => ({
  createSignedDownloadUrl: vi.fn(),
  createSignedUploadUrl: vi.fn(),
  deleteStorageObject: vi.fn(),
  deleteStorageObjects: vi.fn(),
  headObject: vi.fn(),
  uploadBuffer: vi.fn(),
}));
vi.mock("@/lib/storage", () => mockStorage);

import {
  GET as LIST,
  POST as CREATE_RESOURCE,
} from "@/app/api/org/resources/route";
import {
  DELETE as DELETE_RESOURCE,
  PATCH as PATCH_RESOURCE,
} from "@/app/api/org/resources/[id]/route";
import { POST as CREATE_FOLDER } from "@/app/api/org/resources/folders/route";
import {
  DELETE as DELETE_FOLDER,
  PATCH as PATCH_FOLDER,
} from "@/app/api/org/resources/folders/[id]/route";
import { POST as UPLOAD_URL } from "@/app/api/org/resources/upload-url/route";

const ORG = "org-A";

function seat(teamRole: string) {
  mockRequireOrgLeader.mockResolvedValue({
    userId: "staff-1",
    orgId: ORG,
    orgName: "Acme",
    orgType: "COMMUNITY",
    teamRole,
    roadmapEnabled: true,
    error: null,
  });
}

function jsonReq(url: string, method: string, body: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function params(id = "f1") {
  return { params: Promise.resolve({ id }) };
}

/** Every write verb on the library, with a body that would otherwise SUCCEED. */
const WRITES: [string, () => Promise<Response>][] = [
  [
    "POST /api/org/resources (add link)",
    () =>
      CREATE_RESOURCE(
        jsonReq("/api/org/resources", "POST", {
          title: "Brand deck",
          url: "https://example.com/deck",
        }),
      ),
  ],
  [
    "POST /api/org/resources (record upload)",
    () =>
      CREATE_RESOURCE(
        jsonReq("/api/org/resources", "POST", {
          title: "Deck.pdf",
          storagePath: `org-resources/${ORG}/abc/deck.pdf`,
        }),
      ),
  ],
  [
    "POST /api/org/resources/upload-url",
    () =>
      UPLOAD_URL(
        jsonReq("/api/org/resources/upload-url", "POST", {
          filename: "deck.pdf",
          contentType: "application/pdf",
          sizeBytes: 1024,
        }),
      ),
  ],
  [
    "POST /api/org/resources/folders",
    () =>
      CREATE_FOLDER(
        jsonReq("/api/org/resources/folders", "POST", { name: "Brand kit" }),
      ),
  ],
  [
    "PATCH /api/org/resources/folders/[id]",
    () =>
      PATCH_FOLDER(
        jsonReq("/api/org/resources/folders/f1", "PATCH", { name: "Renamed" }),
        params(),
      ),
  ],
  [
    "DELETE /api/org/resources/folders/[id]",
    () =>
      DELETE_FOLDER(
        new NextRequest("http://localhost/api/org/resources/folders/f1", {
          method: "DELETE",
        }),
        params(),
      ),
  ],
  [
    "PATCH /api/org/resources/[id]",
    () =>
      PATCH_RESOURCE(
        jsonReq("/api/org/resources/r1", "PATCH", { title: "Renamed" }),
        params("r1"),
      ),
  ],
  [
    "DELETE /api/org/resources/[id]",
    () =>
      DELETE_RESOURCE(
        new NextRequest("http://localhost/api/org/resources/r1?confirm=1", {
          method: "DELETE",
        }),
        params("r1"),
      ),
  ],
];

beforeEach(() => {
  vi.clearAllMocks();
  mockNavGuard.refuseHiddenNavFeature.mockResolvedValue(null);
});

describe("org resources — a staff (editor) seat is read-only", () => {
  it.each(WRITES)("%s refuses a STAFF seat with 403", async (_label, call) => {
    seat(STAFF_TEAM_ROLE);

    const res = await call();

    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/managed by your org/i);

    // Nothing was written on the way to the refusal, and no upload was signed.
    for (const model of [mockPrisma.orgResource, mockPrisma.orgResourceFolder]) {
      expect(model.create).not.toHaveBeenCalled();
      expect(model.update).not.toHaveBeenCalled();
      expect(model.delete).not.toHaveBeenCalled();
    }
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockStorage.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it.each(WRITES)("%s still admits a real org OWNER", async (_label, call) => {
    seat("OWNER");

    // Past the seat check the handler reaches its real work against a bare
    // prisma fake, so the ONLY claim here is the negative one that matters:
    // an OWNER is never refused BY THE SEAT.
    const res = await call().catch(() => null);

    expect(res?.status).not.toBe(403);
  });

  it("GET is untouched — viewing is the whole point of the staff seat", async () => {
    seat(STAFF_TEAM_ROLE);
    mockPrisma.orgResourceFolder.findMany.mockResolvedValue([]);
    mockPrisma.orgResource.findMany.mockResolvedValue([]);

    const res = await LIST(
      new NextRequest("http://localhost/api/org/resources"),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ folders: [], resources: [] });
  });
});

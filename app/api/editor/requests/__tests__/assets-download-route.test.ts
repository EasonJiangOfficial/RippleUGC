/**
 * GET /api/editor/requests/[id]/assets?download=<assetId> — the branch that
 * keeps a listed file downloadable however long the editor has had the job
 * open.
 *
 * ═══ WHY THIS BRANCH EXISTS ════════════════════════════════════════════════
 * The panel now lists every file the moment the job is opened (owner:
 * *"it should allow me to see all the files"*, *"this should just be the
 * default state"*). That made the listing's own presigned URLs unusable as the
 * download target: they live `EDIT_REQUEST_ASSET_URL_TTL_SECONDS` = 300, and
 * reading the brief and watching the reference video is expected to take
 * longer than five minutes. A list of already-dead buttons is worse than the
 * button it replaced.
 *
 * So the row's href is this route, which mints a signature at the moment of
 * the press. The TTL did not move.
 *
 * ═══ WHAT MUST HOLD ════════════════════════════════════════════════════════
 * The `assetId` is matched against the bundle the caller is ALREADY entitled
 * to, so this cannot become a way to name an object: an id outside that bundle
 * is indistinguishable from a request that does not exist.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));

const mockPrisma = vi.hoisted(() => ({ user: { findUnique: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRateLimit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: () => mockRateLimit() }));

const mockBundle = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/asset-bundle", () => ({
  getEditRequestAssetBundle: (...a: unknown[]) => mockBundle(...a),
}));

import { GET } from "@/app/api/editor/requests/[id]/assets/route";

const params = { params: Promise.resolve({ id: "er_1" }) };
const url = (qs = "") =>
  new Request(`https://app.test/api/editor/requests/er_1/assets${qs}`);

const OK_BUNDLE = {
  ok: true as const,
  editRequestId: "er_1",
  as: "HOLDER",
  expiresInSeconds: 300,
  assets: [
    {
      id: "a1",
      kind: "VIDEO",
      filename: "b-roll.mp4",
      contentType: "video/mp4",
      sizeBytes: 5_000_000,
      url: "https://bucket.test/b-roll.mp4?X-Amz-Signature=abc",
      unavailableReason: null,
    },
    {
      id: "a2",
      kind: "AUDIO",
      filename: "whoosh.wav",
      contentType: "audio/wav",
      sizeBytes: 240_000,
      url: null,
      unavailableReason: "SIGN_FAILED" as const,
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u_editor", error: null });
  mockPrisma.user.findUnique.mockResolvedValue({ adminRole: null });
  mockRateLimit.mockResolvedValue({ allowed: true });
  mockBundle.mockResolvedValue(OK_BUNDLE);
});

describe("?download=<assetId>", () => {
  it("302s to a signature minted on THIS request, not to a stored link", async () => {
    const res = await GET(url("?download=a1") as never, params as never);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      "https://bucket.test/b-roll.mp4?X-Amz-Signature=abc",
    );
    // The bundle is re-entered per press, which is what makes the link fresh.
    expect(mockBundle).toHaveBeenCalledTimes(1);
  });

  it("forbids caching the redirect, because its TARGET expires", async () => {
    // A cached 302 would replay a dead capability and look like a broken
    // download button that only fails the second time.
    const res = await GET(url("?download=a1") as never, params as never);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("404s an assetId that is not in the caller's own bundle", async () => {
    // The id is matched against what they are ALREADY entitled to. This is the
    // property that stops the parameter becoming a way to name a bucket key.
    const res = await GET(url("?download=a_other") as never, params as never);
    expect(res.status).toBe(404);
    expect(res.headers.get("location")).toBeNull();
  });

  it("404s a listed file that could not be signed, rather than redirecting nowhere", async () => {
    const res = await GET(url("?download=a2") as never, params as never);
    expect(res.status).toBe(404);
    expect(res.headers.get("location")).toBeNull();
  });

  it("inherits the bundle's refusal verbatim, and signs nothing", async () => {
    mockBundle.mockResolvedValue({
      ok: false,
      status: 404,
      reason: "NOT_HOLDER",
      message: "That request isn't available to you.",
    });
    const res = await GET(url("?download=a1") as never, params as never);
    expect(res.status).toBe(404);
    expect(res.headers.get("location")).toBeNull();
  });

  it("still returns the JSON listing when no download param is given", async () => {
    const res = await GET(url() as never, params as never);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { assets: unknown[] };
    expect(body.assets).toHaveLength(2);
  });
});

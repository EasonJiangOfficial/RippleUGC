/**
 * POST /api/videos/presign with `reuseUnfinished: true` (sent only by the MCP
 * create_upload tool): a retried upload of the same file within 60 minutes,
 * whose earlier PUT never landed, gets a fresh signed URL for the SAME row and
 * does not spend another daily upload. Off by default, so the app is unchanged.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  session: vi.fn(), rate: vi.fn(), canUpload: vi.fn(), increment: vi.fn(),
  sign: vi.fn(), head: vi.fn(), create: vi.fn(), findFirst: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: () => m.session() }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: (...a: unknown[]) => m.rate(...a) }));
vi.mock("@/lib/plan", () => ({ canUploadVideo: (...a: unknown[]) => m.canUpload(...a), incrementUploadCount: (...a: unknown[]) => m.increment(...a) }));
vi.mock("@/lib/storage", () => ({ createSignedUploadUrl: (...a: unknown[]) => m.sign(...a), headObject: (...a: unknown[]) => m.head(...a) }));
vi.mock("@/lib/prisma", () => ({ prisma: { video: { create: (...a: unknown[]) => m.create(...a), findFirst: (...a: unknown[]) => m.findFirst(...a) } } }));

import { POST } from "@/app/api/videos/presign/route";

const file = { filename: "clip.mp4", contentType: "video/mp4", sizeBytes: 42_000_000 };
const req = (body: unknown) => new NextRequest("https://rippleugc.com/api/videos/presign", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const NOW = new Date("2026-11-18T12:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  m.session.mockResolvedValue({ userId: "u1", error: null });
  m.rate.mockResolvedValue({ allowed: true });
  m.canUpload.mockResolvedValue({ allowed: true });
  m.increment.mockResolvedValue(undefined);
  m.create.mockResolvedValue({});
  m.sign.mockResolvedValue("https://s3.example/signed-put");
  m.findFirst.mockResolvedValue({ id: "earlier-video", storagePath: "u1/earlier-video.mp4" });
  m.head.mockResolvedValue(null);
});

describe("reuseUnfinished", () => {
  it("reuses the same user's unfinished row from the last 60 minutes: same videoId, new URL, no count", async () => {
    const res = await POST(req({ ...file, reuseUnfinished: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ videoId: "earlier-video", uploadUrl: "https://s3.example/signed-put" });
    expect(m.findFirst).toHaveBeenCalledWith({
      where: { userId: "u1", filename: "clip.mp4", sizeBytes: BigInt(42_000_000), mimeType: "video/mp4", clipsDeletedAt: null, createdAt: { gte: new Date(NOW.getTime() - 60 * 60 * 1000) } },
      select: { id: true, storagePath: true }, orderBy: { createdAt: "desc" },
    });
    expect(m.head).toHaveBeenCalledWith("u1/earlier-video.mp4");
    expect(m.sign).toHaveBeenCalledWith("u1/earlier-video.mp4", "video/mp4", 42_000_000);
    expect(m.increment).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });
  it("never reuses a row whose object exists: a new row and a counted upload", async () => {
    m.head.mockResolvedValue({ contentLength: 42_000_000, contentType: "video/mp4" });
    const body = await (await POST(req({ ...file, reuseUnfinished: true }))).json();
    expect(body.videoId).not.toBe("earlier-video");
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(m.increment).toHaveBeenCalledTimes(1);
  });
  it("never reuses another user's row: the lookup is scoped to the session user", async () => {
    m.session.mockResolvedValue({ userId: "u2", error: null });
    m.findFirst.mockResolvedValue(null);
    const body = await (await POST(req({ ...file, reuseUnfinished: true }))).json();
    expect(m.findFirst.mock.calls[0][0].where.userId).toBe("u2");
    expect(body.videoId).not.toBe("earlier-video");
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(m.increment).toHaveBeenCalledTimes(1);
  });
  it("a storage error is not proof of a missing object: a new row", async () => {
    m.head.mockRejectedValue(new Error("S3 down"));
    const body = await (await POST(req({ ...file, reuseUnfinished: true }))).json();
    expect(body.videoId).not.toBe("earlier-video");
    expect(m.increment).toHaveBeenCalledTimes(1);
  });
  it("without the flag behaves exactly as today: no lookup, a new row, a counted upload", async () => {
    const res = await POST(req(file));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(Object.keys(body).sort()).toEqual(["uploadUrl", "videoId"]);
    expect(m.findFirst).not.toHaveBeenCalled();
    expect(m.head).not.toHaveBeenCalled();
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(m.increment).toHaveBeenCalledTimes(1);
  });
  it("keeps the MIME, size, rate and plan checks ahead of reuse", async () => {
    expect((await POST(req({ ...file, contentType: "image/png", reuseUnfinished: true }))).status).toBe(415);
    expect((await POST(req({ ...file, sizeBytes: 600 * 1024 * 1024, reuseUnfinished: true }))).status).toBe(413);
    m.rate.mockResolvedValueOnce({ allowed: false });
    expect((await POST(req({ ...file, reuseUnfinished: true }))).status).toBe(429);
    m.canUpload.mockResolvedValueOnce({ allowed: false, reason: "Daily limit reached" });
    expect((await POST(req({ ...file, reuseUnfinished: true }))).status).toBe(429);
    expect(m.findFirst).not.toHaveBeenCalled();
    expect(m.sign).not.toHaveBeenCalled();
  });
  it("never returns the storage path", async () => {
    expect(JSON.stringify(await (await POST(req({ ...file, reuseUnfinished: true }))).json())).not.toContain("u1/");
  });
});

describe("the app never sends reuseUnfinished", () => {
  it("no file under components/ or app/ outside this route sends it", () => {
    const root = process.cwd();
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "__tests__") continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx)$/.test(name) && readFileSync(path, "utf8").includes("reuseUnfinished")) hits.push(path.slice(root.length + 1));
      }
    };
    walk(join(root, "components"));
    walk(join(root, "app"));
    expect(hits).toEqual(["app/api/videos/presign/handler.ts"]);
  });
});

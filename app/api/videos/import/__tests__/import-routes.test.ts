import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  session: vi.fn(), rate: vi.fn(), cap: vi.fn(), add: vi.fn(), getJob: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: m.session }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: m.rate }));
vi.mock("@/lib/plan", () => ({ canUploadVideo: m.cap }));
vi.mock("bullmq", () => {
  function Queue() {}
  Queue.prototype.add = m.add;
  Queue.prototype.getJob = m.getJob;
  return { Queue };
});
vi.mock("@/lib/redis-connection", () => ({ getQueuePrefix: () => "bull-test", getRedisConnection: vi.fn().mockReturnValue({}) }));
vi.mock("@/lib/inspiration/ask", () => ({}));

const { POST } = await import("../route");
const { GET } = await import("../[id]/route");

const post = (body: unknown) => POST(new NextRequest("http://localhost/api/videos/import", { method: "POST", body: JSON.stringify(body) }));
const status = (id: string) => GET(new NextRequest(`http://localhost/api/videos/import/${id}`), { params: Promise.resolve({ id }) });
const DRIVE = "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view";

beforeEach(() => {
  vi.resetAllMocks();
  m.session.mockResolvedValue({ userId: "user-1", error: null });
  m.rate.mockResolvedValue({ allowed: true, remaining: 9, retryAfterSec: 0 });
  m.cap.mockResolvedValue({ allowed: true });
  m.add.mockResolvedValue({});
});

describe("POST /api/videos/import", () => {
  it("enqueues only { userId, source } and returns the importId", async () => {
    const res = await post({ source: { kind: "drive", url: DRIVE } });
    expect(res.status).toBe(202);
    const { importId } = await res.json();
    expect(importId).toMatch(/^[a-z0-9]{20,40}$/);
    expect(m.add).toHaveBeenCalledTimes(1);
    const [name, data, options] = m.add.mock.calls[0];
    expect(name).toBe("video-import");
    expect(data).toEqual({ userId: "user-1", source: { kind: "drive", url: DRIVE } });
    expect(options).toEqual({ jobId: importId });
  });

  it.each([
    "https://evil.example/file/d/1AbCdEfGhIjKlMnOp/view",
    "https://drive.google.com.evil.example/file/d/1AbCdEfGhIjKlMnOp/view",
    "http://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view",
  ])("refuses a non-Drive host given as drive: %s", async url => {
    const res = await post({ source: { kind: "drive", url } });
    expect(res.status).toBe(400);
    expect(m.add).not.toHaveBeenCalled();
  });

  it("refuses an http file link and unknown fields", async () => {
    expect((await post({ source: { kind: "url", url: "http://files.example.com/a.mp4" } })).status).toBe(400);
    expect((await post({ source: { kind: "url", url: "https://files.example.com/a.mp4" }, userId: "someone-else" })).status).toBe(400);
    expect(m.add).not.toHaveBeenCalled();
  });

  it("returns 403 with the plan message when over the upload cap", async () => {
    m.cap.mockResolvedValue({ allowed: false, reason: "You've reached your daily limit of 5 posts." });
    const res = await post({ source: { kind: "url", url: "https://files.example.com/a.mp4" } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "You've reached your daily limit of 5 posts.", upgradeRequired: true });
    expect(m.add).not.toHaveBeenCalled();
  });

  it("treats a Drive share link sent as a file URL as the Drive kind", async () => {
    const res = await post({ source: { kind: "url", url: DRIVE } });
    expect(res.status).toBe(202);
    expect(m.add.mock.calls[0][1]).toEqual({ userId: "user-1", source: { kind: "drive", url: DRIVE } });
  });

  it("refuses a Drive folder link sent as a file URL", async () => {
    const res = await post({ source: { kind: "url", url: "https://drive.google.com/drive/folders/abc" } });
    expect(res.status).toBe(400);
    expect(m.add).not.toHaveBeenCalled();
  });

  it("caps imports at 50 a day per user", async () => {
    m.rate.mockImplementation(async (key: string) => key.startsWith("video-import-day:")
      ? { allowed: false, remaining: 0, retryAfterSec: 40000 }
      : { allowed: true, remaining: 9, retryAfterSec: 0 });
    const res = await post({ source: { kind: "url", url: "https://files.example.com/a.mp4" } });
    expect(res.status).toBe(429);
    expect((await res.json()).error).toBe("You have reached the limit of 50 imports a day. Try again tomorrow.");
    expect(m.rate).toHaveBeenCalledWith("video-import-day:user-1", { maxRequests: 50, windowSec: 86400 });
    expect(m.add).not.toHaveBeenCalled();
  });

  it("rate-limits per user at 10 an hour", async () => {
    m.rate.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 1200 });
    const res = await post({ source: { kind: "url", url: "https://files.example.com/a.mp4" } });
    expect(res.status).toBe(429);
    expect(m.rate).toHaveBeenCalledWith("video-import:user-1", { maxRequests: 10, windowSec: 3600 });
    expect(m.add).not.toHaveBeenCalled();
  });
});

describe("GET /api/videos/import/[id]", () => {
  const job = (state: string, extra = {}) => ({ data: { userId: "user-1", source: { kind: "url", url: "https://x.example/a" } }, getState: async () => state, ...extra });

  it("returns 404 for another user's job", async () => {
    m.getJob.mockResolvedValue({ ...job("completed"), data: { userId: "user-2" }, returnvalue: { videoId: "v1" } });
    expect((await status("abc123abc123abc123abc1")).status).toBe(404);
  });

  it("returns 404 for a missing job", async () => {
    m.getJob.mockResolvedValue(undefined);
    expect((await status("abc123abc123abc123abc1")).status).toBe(404);
  });

  it.each([
    ["waiting", { status: "queued" }],
    ["delayed", { status: "queued" }],
    ["active", { status: "downloading" }],
  ])("maps %s", async (state, body) => {
    m.getJob.mockResolvedValue(job(state));
    expect(await (await status("abc123abc123abc123abc1")).json()).toEqual(body);
  });

  it("returns the videoId when done", async () => {
    m.getJob.mockResolvedValue(job("completed", { returnvalue: { videoId: "vid123" } }));
    expect(await (await status("abc123abc123abc123abc1")).json()).toEqual({ status: "done", videoId: "vid123" });
  });

  it("shows only user-facing failure messages", async () => {
    m.getJob.mockResolvedValue(job("failed", { failedReason: "That link is not a video" }));
    expect(await (await status("abc123abc123abc123abc1")).json()).toEqual({ status: "failed", error: "That link is not a video" });
    m.getJob.mockResolvedValue(job("failed", { failedReason: "connect ECONNREFUSED 10.0.0.1:5432" }));
    expect(await (await status("abc123abc123abc123abc1")).json()).toEqual({ status: "failed", error: "The import failed. Try again." });
  });
});

/**
 * GET /api/posts/[id] — Ultra viral-script P3 format-context join.
 *
 * Covers:
 *   - a post WITH trendingFormatId gets `trendingFormat: { name, description }`
 *     joined onto the response;
 *   - a post with NO trendingFormatId gets `trendingFormat: null` AND issues
 *     zero trendingFormat queries (no wasted lookup);
 *   - a stamped trendingFormatId whose TrendingFormat has since been deleted/
 *     unpublished resolves to `trendingFormat: null`, not a crash.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.fn();
const findFirstMock = vi.fn();
const trendingFormatFindUniqueMock = vi.fn();

const store = vi.hoisted(() => ({
  posts: [] as any[],
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => resolveActingUserIdMock(),
}));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: vi.fn(), getJob: vi.fn() },
  engagementQueue: { getJob: vi.fn() },
  cancelWarmupJobs: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(async () => "https://signed.example/v.mp4"),
  deleteStorageObject: vi.fn(),
  getPublicUrl: vi.fn(() => "https://public.example/v.mp4"),
}));
vi.mock("@/lib/plan", () => ({ canCreatePost: vi.fn() }));
vi.mock("@/lib/approval/gate", () => ({ postNeedsApproval: vi.fn(() => false) }));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn() }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findFirst: (args: any) => findFirstMock(args),
    },
    trendingFormat: {
      findUnique: (args: any) => trendingFormatFindUniqueMock(args),
    },
    platformPost: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    unifiedVideo: { findFirst: vi.fn(async () => null) },
  },
}));

import { GET } from "@/app/api/posts/[id]/route";

function installFindFirst() {
  findFirstMock.mockImplementation(async ({ where }: any) => {
    const post = store.posts.find(
      (p) => p.id === where.id && p.userId === where.userId,
    );
    if (!post) return null;
    return {
      ...post,
      video: null,
      campaign: null,
      targets: [],
      logs: [],
      engagementSessions: [],
      approvalRecords: [],
    };
  });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = new NextRequest("http://localhost/api/posts/x");

beforeEach(() => {
  store.posts.length = 0;
  findFirstMock.mockReset();
  trendingFormatFindUniqueMock.mockReset();
  installFindFirst();
  resolveActingUserIdMock.mockResolvedValue({
    actingUserId: "creator-1",
    error: null,
  });
});

describe("GET /api/posts/[id] — format-context join", () => {
  it("joins trendingFormat name+description when trendingFormatId is set", async () => {
    store.posts.push({
      id: "post-1",
      userId: "creator-1",
      status: "SCHEDULED",
      description: "cap",
      script: "script text",
      scheduledAt: new Date(),
      createdAt: new Date(),
      trendingFormatId: "fmt-1",
    });
    trendingFormatFindUniqueMock.mockResolvedValue({
      name: "POV Hook",
      description: "Grabs attention fast.",
    });

    const res = await GET(req, ctx("post-1"));
    const body = await res.json();

    expect(body.trendingFormat).toEqual({
      name: "POV Hook",
      description: "Grabs attention fast.",
    });
    expect(trendingFormatFindUniqueMock).toHaveBeenCalledWith({
      where: { id: "fmt-1" },
      select: { name: true, description: true },
    });
  });

  it("trendingFormat: null and ZERO lookups when the post has no trendingFormatId", async () => {
    store.posts.push({
      id: "post-2",
      userId: "creator-1",
      status: "SCHEDULED",
      description: "cap",
      scheduledAt: new Date(),
      createdAt: new Date(),
      trendingFormatId: null,
    });

    const res = await GET(req, ctx("post-2"));
    const body = await res.json();

    expect(body.trendingFormat).toBeNull();
    expect(trendingFormatFindUniqueMock).not.toHaveBeenCalled();
  });

  it("trendingFormat: null (not a crash) when the stamped format has since been deleted/unpublished", async () => {
    store.posts.push({
      id: "post-3",
      userId: "creator-1",
      status: "SCHEDULED",
      description: "cap",
      scheduledAt: new Date(),
      createdAt: new Date(),
      trendingFormatId: "fmt-deleted",
    });
    trendingFormatFindUniqueMock.mockResolvedValue(null);

    const res = await GET(req, ctx("post-3"));
    const body = await res.json();

    expect(body.trendingFormat).toBeNull();
  });
});

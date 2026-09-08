import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ post: {} as Record<string, any>, takeOwnershipBeforeCaption: false }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  scheduledPost: {
    updateMany: vi.fn(async ({ where, data }) => {
      if ("description" in data && state.takeOwnershipBeforeCaption) state.post.publishTransport = "SWELLO";
      if (where.id !== state.post.id || where.userId !== state.post.userId) return { count: 0 };
      if ("publishTransport" in where && where.publishTransport !== state.post.publishTransport) return { count: 0 };
      if ("description" in where && where.description !== state.post.description) return { count: 0 };
      if (where.OR && state.post.script) return { count: 0 };
      Object.assign(state.post, data);
      return { count: 1 };
    }),
    findUniqueOrThrow: vi.fn(async () => ({ ...state.post })),
  },
  trendVideo: { findUnique: vi.fn(async () => ({ caption: "Reference caption", transcript: "Planning script", thumbnailUrl: null, mediaUrl: null, postUrl: null, platform: "INSTAGRAM", createdAt: new Date("2026-09-01") })) },
} }));
import { linkReferenceVideo } from "@/lib/posts/reference-video";
beforeEach(() => {
  state.post = { id: "post", userId: "owner", publishTransport: null, description: "", script: null };
  state.takeOwnershipBeforeCaption = false;
});
describe("reference metadata cannot rewrite a partner-owned publishing caption", () => {
  it.each(["SWELLO", "unknown-provider"])("preserves caption for %s while linking reference and script", async transport => {
    state.post.publishTransport = transport;
    const result = await linkReferenceVideo("post", "TREND_VIDEO", "reference", "owner");
    expect(result.description).toBe("");
    expect(result.referenceVideoId).toBe("reference");
    expect(result.script).toBe("Planning script");
  });
  it("does not auto-fill if ownership changes immediately before the caption write", async () => {
    state.takeOwnershipBeforeCaption = true;
    const result = await linkReferenceVideo("post", "TREND_VIDEO", "reference", "owner");
    expect(result.description).toBe("");
    expect(result.referenceVideoId).toBe("reference");
  });
  it("still auto-fills an empty legacy caption", async () => {
    const result = await linkReferenceVideo("post", "TREND_VIDEO", "reference", "owner");
    expect(result.description).toBe("Reference caption");
    expect(result.script).toBe("Planning script");
  });
});

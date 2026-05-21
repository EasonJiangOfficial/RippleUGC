import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Search mock ────────────────────────────────────────────────────────────
const { searchTrendVideosMock } = vi.hoisted(() => ({
  searchTrendVideosMock: vi.fn(),
}));
vi.mock("@/lib/inspiration/search", () => ({
  searchTrendVideos: searchTrendVideosMock,
}));

import {
  buildAskSystemPrompt,
  buildAskUserPrompt,
  formatVideoBlock,
  retrieveAskContext,
  RETRIEVAL_K,
  ASK_NO_RESULTS_ANSWER,
} from "@/lib/inspiration/ask";

beforeEach(() => {
  vi.clearAllMocks();
});

const sampleVideo = {
  id: "v1",
  nicheId: "n1",
  platform: "TIKTOK",
  creatorHandle: "alice",
  caption: "the best app i found",
  hook: "POV: you found the best app",
  format: "POV hook",
  thumbnailUrl: null,
  postUrl: "https://t/1",
  viewCount: 12_345,
  likeCount: 678,
  commentCount: 9,
  postedAt: new Date(),
  similarity: 0.9,
};

describe("formatVideoBlock", () => {
  it("renders a numbered block with hook, caption, format and stats", () => {
    const block = formatVideoBlock(sampleVideo, 1);
    expect(block).toContain("[1]");
    expect(block).toContain("@alice");
    expect(block).toContain("POV hook");
    expect(block).toContain("12,345 views");
  });

  it("falls back to placeholders for missing fields", () => {
    const block = formatVideoBlock(
      { ...sampleVideo, hook: null, caption: null, format: null },
      2,
    );
    expect(block).toContain("hook: (none)");
    expect(block).toContain("caption: (none)");
    expect(block).toContain("format: unknown");
  });
});

describe("buildAskSystemPrompt", () => {
  it("instructs the model to ground every claim and cite videos", () => {
    const prompt = buildAskSystemPrompt();
    expect(prompt).toMatch(/cite/i);
    expect(prompt).toMatch(/retrieved videos/i);
  });
});

describe("buildAskUserPrompt", () => {
  it("includes the retrieved video blocks and the question", () => {
    const prompt = buildAskUserPrompt("What hooks work?", ["[1] foo", "[2] bar"]);
    expect(prompt).toContain("[1] foo");
    expect(prompt).toContain("[2] bar");
    expect(prompt).toContain("Question: What hooks work?");
  });

  it("handles an empty retrieval gracefully", () => {
    const prompt = buildAskUserPrompt("Anything?", []);
    expect(prompt).toContain("no videos were retrieved");
    expect(prompt).toContain("Question: Anything?");
  });
});

describe("retrieveAskContext", () => {
  it("builds numbered citations and video blocks from search results", async () => {
    searchTrendVideosMock.mockResolvedValue([
      sampleVideo,
      { ...sampleVideo, id: "v2", creatorHandle: "bob", postUrl: "https://t/2" },
    ]);

    const ctx = await retrieveAskContext("hooks", { nicheId: "n1" });
    expect(ctx.citations).toHaveLength(2);
    expect(ctx.citations[0]).toMatchObject({ index: 1, trendVideoId: "v1" });
    expect(ctx.citations[1]).toMatchObject({ index: 2, trendVideoId: "v2" });
    expect(ctx.videoBlocks).toHaveLength(2);
    expect(ctx.videoBlocks[0]).toContain("[1]");

    // Retrieval is capped at the top-K constant.
    expect(searchTrendVideosMock).toHaveBeenCalledWith("hooks", {
      nicheId: "n1",
      limit: RETRIEVAL_K,
    });
  });

  it("returns empty context when search finds nothing", async () => {
    searchTrendVideosMock.mockResolvedValue([]);
    const ctx = await retrieveAskContext("nothing here");
    expect(ctx.citations).toEqual([]);
    expect(ctx.videoBlocks).toEqual([]);
  });

  it("propagates errors from the search layer", async () => {
    searchTrendVideosMock.mockRejectedValue(new Error("no openai key"));
    await expect(retrieveAskContext("q")).rejects.toThrow(/openai/i);
  });
});

describe("ASK_NO_RESULTS_ANSWER", () => {
  it("is a non-empty grounded fallback string", () => {
    expect(ASK_NO_RESULTS_ANSWER.length).toBeGreaterThan(20);
  });
});

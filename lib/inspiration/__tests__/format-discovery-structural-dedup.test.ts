import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const { prismaMock, embedTextMock } = vi.hoisted(() => ({
  embedTextMock: vi.fn(),
  prismaMock: {
    $queryRaw: vi.fn(),
    trendVideo: { findMany: vi.fn().mockResolvedValue([]) },
    publicCreatorVideo: { findMany: vi.fn().mockResolvedValue([]) },
    trendingFormatExampleVideo: { findMany: vi.fn().mockResolvedValue([]) },
    trendingFormat: {
      findMany: vi.fn(),
      count: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
// PARTIAL mock: keep every real export and stub only the network call this
// suite is about. Listing exports by hand broke the moment openai.ts gained
// the endpoint resolvers (openAiBaseUrl / openAiChatModel) that
// format-discovery now calls on every LLM request — the missing export threw
// inside the judge's own try/catch and read as "not a duplicate".
vi.mock("../openai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../openai")>()),
  embedText: embedTextMock,
}));

import {
  DESCRIPTION_EMBEDDING_DEDUP_THRESHOLD,
  isDuplicateOfExistingFormat,
  type ClusterCandidate,
  type LLMNamingOutput,
} from "../format-discovery";

function buildCandidate(): ClusterCandidate {
  return {
    videoRefs: [],
    currentNicheId: "niche_dating",
    experimentalNicheIds: [],
    avgCosineSimilarity: 0.9,
    centroid: new Array(1536).fill(0),
    topHooks: [],
    topVideosByViews: [],
    nicheDistribution: [],
  };
}

const originalOpenAiKey = process.env.OPENAI_API_KEY;
const originalFetch = global.fetch;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.OPENAI_API_KEY = "test-key";
  embedTextMock.mockResolvedValue(new Array(1536).fill(0.01));
  prismaMock.trendingFormatExampleVideo.findMany.mockResolvedValue([]);
  global.fetch = vi.fn();
});

afterEach(() => {
  process.env.OPENAI_API_KEY = originalOpenAiKey;
  global.fetch = originalFetch;
});

describe("post-LLM structural dedup", () => {
  it("rejects a candidate that matches a manual format description embedding", async () => {
    const llmOutput: LLMNamingOutput = {
      name: "Date Dilemma",
      description:
        "Viewers choose between two awkward dating scenarios using an either-or prompt.",
    };

    prismaMock.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: "fmt_manual_wyr",
          name: "Would You Rather",
          distance: 1 - DESCRIPTION_EMBEDDING_DEDUP_THRESHOLD - 0.01,
        },
      ]);
    prismaMock.trendingFormat.findMany.mockResolvedValueOnce([
      { name: "Would You Rather" },
    ]);

    const result = await isDuplicateOfExistingFormat(
      buildCandidate(),
      llmOutput,
    );

    expect(result.duplicate).toBe(true);
    expect(result.reason).toContain("description embedding similarity");
    expect(result.reason).toContain("Would You Rather");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("rejects a structural duplicate when the LLM judge returns an existing format id", async () => {
    const llmOutput: LLMNamingOutput = {
      name: "Acceptance Dilemma",
      description:
        "Creator applies to something unlikely and frames the story around getting rejected.",
    };

    prismaMock.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: "fmt_rejected", name: "Rejected Application", distance: 0.3 },
      ]);
    prismaMock.trendingFormat.findMany
      .mockResolvedValueOnce([{ name: "I applied to a ___ to get Rejected" }])
      .mockResolvedValueOnce([
        {
          id: "fmt_rejected",
          name: "I applied to a ___ to get Rejected",
          description:
            "Creator applies to an institution or role with the explicit goal of getting rejected.",
        },
      ]);
    prismaMock.trendingFormat.count.mockResolvedValueOnce(1);
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        choices: [
          { message: { content: JSON.stringify({ duplicateOf: "fmt_rejected" }) } },
        ],
      }),
    } as Response);

    const result = await isDuplicateOfExistingFormat(
      buildCandidate(),
      llmOutput,
    );

    expect(result.duplicate).toBe(true);
    expect(result.reason).toContain("LLM structural dedup");
    expect(result.reason).toContain("fmt_rejected");
  });

  it("does not merge genuinely distinct formats when embedding and LLM judge both say no", async () => {
    const llmOutput: LLMNamingOutput = {
      name: "Professor Challenge",
      description:
        "A creator tests whether an expert can solve or explain a surprising challenge.",
    };

    prismaMock.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: "fmt_wyr", name: "Would You Rather", distance: 0.19 },
      ]);
    prismaMock.trendingFormat.findMany
      .mockResolvedValueOnce([{ name: "Would You Rather" }])
      .mockResolvedValueOnce([
        {
          id: "fmt_wyr",
          name: "Would You Rather",
          description:
            "Audience is asked to choose between two options or scenarios.",
        },
      ]);
    prismaMock.trendingFormat.count.mockResolvedValueOnce(1);
    vi.mocked(global.fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ duplicateOf: null }) } }],
      }),
    } as Response);

    const result = await isDuplicateOfExistingFormat(
      buildCandidate(),
      llmOutput,
    );

    expect(result).toEqual({ duplicate: false });
  });
});

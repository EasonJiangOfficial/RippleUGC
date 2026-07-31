/**
 * lib/ultra/__tests__/script-drop-llm-adaptation.test.ts — Ultra viral-script
 * P2 (§3.3 LLM script adaptation), wiring-level coverage.
 *
 * `lib/ultra/generate-script.ts`'s own suite (generate-script.test.ts) covers
 * the pure prompt-build/validation logic and the LLM call's graceful
 * degradation in isolation. This file covers the WIRING inside
 * `processCampaign`/`runUltraScriptDrop`:
 *   - no key → zero LLM calls, verbatim row, provenance null
 *   - LLM throws for one row → that row falls back, OTHER rows in the SAME
 *     run still get LLM scripts (per-row isolation), the drop completes
 *   - zod-invalid LLM output → fallback, provenance null
 *   - success → script + caption written, provenance stamped, the
 *     reference-video link and trendingFormatId are untouched by the LLM step
 *   - the per-run budget cap: over-cap picks fall back to verbatim with NO
 *     LLM call past the cap (exact call-count assertion)
 *   - the built prompt reaches the LLM carrying transcript/hook/format/
 *     campaign context, sourced from the REAL picked-video + campaign rows
 *
 * `global.fetch` is mocked (the actual LLM I/O), matching the house pattern
 * from `lib/inspiration/__tests__/format-discovery-structural-dedup.test.ts`.
 * `generatePersonalizedScript` itself is REAL — this is a wiring test, not a
 * re-test of its own unit suite.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  listSources: vi.fn(),
  linkReferenceVideo: vi.fn(),
  enqueueEmail: vi.fn(),
  recordAlert: vi.fn(),
  adminRecipients: vi.fn(),
}));

const prismaMock = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  scheduledPost: {
    count: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    findFirst: vi.fn(),
  },
  campaignRefreshLink: { findMany: vi.fn() },
  trendVideo: { findMany: vi.fn() },
  publicCreatorVideo: { findMany: vi.fn() },
  trendingFormatNiche: { findMany: vi.fn() },
  trendingFormat: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/refresh/inspiration-read", () => ({
  listCampaignInspirationSourcesFromTargets: (...a: unknown[]) => h.listSources(...a),
}));
vi.mock("@/lib/posts/reference-video", () => ({
  linkReferenceVideo: (...a: unknown[]) => h.linkReferenceVideo(...a),
}));
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: (...a: unknown[]) => h.enqueueEmail(...a),
}));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => h.recordAlert(...a),
}));
vi.mock("@/lib/admin-recipients", () => ({
  adminRecipients: (...a: unknown[]) => h.adminRecipients(...a),
}));

import { runUltraScriptDrop } from "@/lib/ultra/script-drop";

import { ENTITLED_MANAGED_CREATOR } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
const NOW = new Date("2026-07-13T07:00:00.000Z");
const PAST = new Date("2026-01-01T00:00:00.000Z");

const originalOpenAiKey = process.env.OPENAI_API_KEY;
const originalFetch = global.fetch;

function oneVideoSource(video: { id: string; caption: string | null; transcript: string | null }) {
  return [
    {
      videos: [
        {
          id: video.id,
          caption: video.caption,
          transcript: video.transcript,
          viewCount: 1000,
          postedAt: new Date("2026-07-01T00:00:00.000Z"),
        },
      ],
    },
  ];
}

function twoVideoSource() {
  return [
    {
      videos: [
        {
          id: "v1",
          caption: "cap 1",
          transcript: "This is the first reference transcript.",
          viewCount: 9000,
          postedAt: new Date("2026-07-12T00:00:00.000Z"),
        },
        {
          id: "v2",
          caption: "cap 2",
          transcript: "This is the second reference transcript.",
          viewCount: 8000,
          postedAt: new Date("2026-07-12T00:00:00.000Z"),
        },
      ],
    },
  ];
}

function oneCampaign(overrides: Partial<Record<string, unknown>> = {}) {
  return [
    {
      id: "u1",
      email: "creator@example.com",
      ...ENTITLED_MANAGED_CREATOR,
      name: "Creator",
      campaigns: [
        {
          id: "camp-A",
          name: "Alpha Launch",
          description: "Skincare routine tips for oily skin.",
          dailyVideos: 1,
          createdAt: PAST,
          brandId: null,
          nicheId: null,
          ...overrides,
        },
      ],
    },
  ];
}

function validLlmContent(overrides: Partial<Record<string, unknown>> = {}) {
  return JSON.stringify({
    hook: "You're doing your skincare routine WRONG.",
    beats: ["Show the mistake.", "Show the fix.", "Show the glow-up."],
    cta: "Follow for more skin tips.",
    caption: "The skincare fix nobody tells you about ✨",
    ...overrides,
  });
}

function mockFetchSequence(...responses: Array<"ok" | "reject" | { badJson: true } | { invalid: true }>) {
  const fetchMock = global.fetch as ReturnType<typeof vi.fn>;
  for (const r of responses) {
    if (r === "reject") {
      fetchMock.mockImplementationOnce(() => Promise.reject(new Error("network error")));
    } else if (r === "ok") {
      fetchMock.mockImplementationOnce(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: validLlmContent() } }] }),
          text: async () => "",
        } as Response),
      );
    } else if ("badJson" in r) {
      fetchMock.mockImplementationOnce(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: "not json {{{" } }] }),
          text: async () => "",
        } as Response),
      );
    } else if ("invalid" in r) {
      fetchMock.mockImplementationOnce(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify({ hook: "H", beats: ["b"] }) } }], // missing cta + caption
          }),
          text: async () => "",
        } as Response),
      );
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.scheduledPost.count.mockResolvedValue(0);
  prismaMock.scheduledPost.findMany.mockResolvedValue([]);
  prismaMock.scheduledPost.create.mockImplementation(async (args: { data: { id?: string } }) => ({
    id: args.data.id ?? "post-mocked",
  }));
  prismaMock.scheduledPost.delete.mockResolvedValue({ id: "post-1" });
  prismaMock.scheduledPost.findFirst.mockResolvedValue(null);
  prismaMock.campaignRefreshLink.findMany.mockResolvedValue([]);
  prismaMock.trendVideo.findMany.mockResolvedValue([]);
  prismaMock.publicCreatorVideo.findMany.mockResolvedValue([]);
  prismaMock.trendingFormatNiche.findMany.mockResolvedValue([]);
  prismaMock.trendingFormat.findMany.mockResolvedValue([]);
  prismaMock.connectedAccount.findMany.mockResolvedValue([]);
  h.listSources.mockResolvedValue([]);
  h.linkReferenceVideo.mockResolvedValue(undefined);
  h.enqueueEmail.mockResolvedValue(undefined);
  h.recordAlert.mockResolvedValue(undefined);
  h.adminRecipients.mockResolvedValue(["admin@example.com"]);
  global.fetch = vi.fn();
});

afterEach(() => {
  process.env.OPENAI_API_KEY = originalOpenAiKey;
  global.fetch = originalFetch;
});

describe("LLM script adaptation — graceful degradation (no key)", () => {
  it("no OpenAI key → zero LLM calls, verbatim row, provenance stays null", async () => {
    delete process.env.OPENAI_API_KEY;
    h.listSources.mockResolvedValue(
      oneVideoSource({ id: "v1", caption: "Buy now #ad deal", transcript: "Say hello and smile" }),
    );
    prismaMock.user.findMany.mockResolvedValue(oneCampaign());

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.rowsCreated).toBe(1);
    expect(global.fetch).not.toHaveBeenCalled();
    // The extra lookups the LLM step would need are ALSO skipped entirely.
    expect(prismaMock.trendingFormat.findMany).not.toHaveBeenCalled();
    expect(prismaMock.connectedAccount.findMany).not.toHaveBeenCalled();

    const data = prismaMock.scheduledPost.create.mock.calls[0][0].data;
    expect(data.script).toBe("Say hello and smile");
    expect(data.description).toBe("Buy now deal");
    expect(data.scriptModel).toBeNull();
    expect(data.scriptGeneratedAt).toBeNull();
  });
});

describe("LLM script adaptation — per-row isolation on failure", () => {
  it("row 1's LLM throw falls back to verbatim; row 2 in the SAME run still gets an LLM script", async () => {
    process.env.OPENAI_API_KEY = "test-key";
    h.listSources.mockResolvedValue(twoVideoSource());
    prismaMock.user.findMany.mockResolvedValue(oneCampaign({ dailyVideos: 2 }));
    mockFetchSequence("reject", "ok");

    const summary = await runUltraScriptDrop(NOW);

    // The drop completed cleanly — a per-row LLM failure is NOT a slot
    // failure or a campaign failure; it's a graceful, silent fallback.
    expect(summary.rowsCreated).toBe(2);
    expect(summary.slotsFailed).toBe(0);
    expect(summary.campaignsFailed).toBe(0);
    expect(global.fetch).toHaveBeenCalledTimes(2);

    const row1 = prismaMock.scheduledPost.create.mock.calls[0][0].data;
    const row2 = prismaMock.scheduledPost.create.mock.calls[1][0].data;

    // Row 1: LLM threw → verbatim fallback, provenance null.
    expect(row1.script).toBe("This is the first reference transcript.");
    expect(row1.scriptModel).toBeNull();
    expect(row1.scriptGeneratedAt).toBeNull();

    // Row 2: LLM succeeded → personalized script, provenance stamped.
    expect(row2.script).toContain("HOOK:");
    expect(row2.script).toContain("You're doing your skincare routine WRONG.");
    expect(row2.description).toBe("The skincare fix nobody tells you about ✨");
    expect(row2.scriptModel).toBe("gpt-4o-mini");
    expect(row2.scriptGeneratedAt).toEqual(NOW);
  });
});

describe("LLM script adaptation — zod-invalid output falls back", () => {
  it("missing cta/caption fields → verbatim fallback, provenance null", async () => {
    process.env.OPENAI_API_KEY = "test-key";
    h.listSources.mockResolvedValue(
      oneVideoSource({ id: "v1", caption: "cap", transcript: "The verbatim reference script." }),
    );
    prismaMock.user.findMany.mockResolvedValue(oneCampaign());
    mockFetchSequence({ invalid: true });

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.rowsCreated).toBe(1);
    const data = prismaMock.scheduledPost.create.mock.calls[0][0].data;
    expect(data.script).toBe("The verbatim reference script.");
    expect(data.scriptModel).toBeNull();
    expect(data.scriptGeneratedAt).toBeNull();
  });

  it("malformed JSON content → verbatim fallback, provenance null", async () => {
    process.env.OPENAI_API_KEY = "test-key";
    h.listSources.mockResolvedValue(
      oneVideoSource({ id: "v1", caption: "cap", transcript: "Another verbatim script." }),
    );
    prismaMock.user.findMany.mockResolvedValue(oneCampaign());
    mockFetchSequence({ badJson: true });

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.rowsCreated).toBe(1);
    const data = prismaMock.scheduledPost.create.mock.calls[0][0].data;
    expect(data.script).toBe("Another verbatim script.");
    expect(data.scriptModel).toBeNull();
  });
});

describe("LLM script adaptation — success path leaves reference/format provenance untouched", () => {
  it("stamps script/caption/provenance on success; linkReferenceVideo + trendingFormatId are unaffected", async () => {
    process.env.OPENAI_API_KEY = "test-key";
    h.listSources.mockResolvedValue(
      oneVideoSource({ id: "v1", caption: "raw caption", transcript: "The verbatim reference script." }),
    );
    prismaMock.user.findMany.mockResolvedValue(oneCampaign());
    mockFetchSequence("ok");

    const summary = await runUltraScriptDrop(NOW);

    expect(summary.rowsCreated).toBe(1);
    const data = prismaMock.scheduledPost.create.mock.calls[0][0].data;
    expect(data.script).toContain("HOOK:");
    expect(data.description).toBe("The skincare fix nobody tells you about ✨");
    expect(data.scriptModel).toBe("gpt-4o-mini");
    expect(data.scriptGeneratedAt).toEqual(NOW);
    // Tier-1 pick — trendingFormatId is still null (LLM personalization is
    // orthogonal to reference-video provenance).
    expect(data.trendingFormatId).toBeNull();
    // The reference-video link uses the ORIGINAL picked video id/type, not
    // anything derived from the LLM output.
    expect(h.linkReferenceVideo).toHaveBeenCalledWith(
      expect.any(String),
      "PUBLIC_CREATOR_VIDEO",
      "v1",
      "u1",
    );
  });
});

describe("LLM script adaptation — per-run budget cap", () => {
  it("over-cap picks fall back to verbatim with NO LLM call past the cap (exact call-count assertion)", async () => {
    process.env.OPENAI_API_KEY = "test-key";
    h.listSources.mockResolvedValue(twoVideoSource());
    prismaMock.user.findMany.mockResolvedValue(oneCampaign({ dailyVideos: 2 }));
    mockFetchSequence("ok"); // only the first (under-cap) call may reach fetch

    const summary = await runUltraScriptDrop(NOW, { maxLlmGenerationsPerRun: 1 });

    expect(summary.rowsCreated).toBe(2);
    // EXACT count — the cap must stop the second attempt before it ever calls fetch.
    expect(global.fetch).toHaveBeenCalledTimes(1);

    const row1 = prismaMock.scheduledPost.create.mock.calls[0][0].data;
    const row2 = prismaMock.scheduledPost.create.mock.calls[1][0].data;
    expect(row1.scriptModel).toBe("gpt-4o-mini"); // under cap, succeeded
    expect(row2.scriptModel).toBeNull(); // over cap → verbatim
    expect(row2.script).toBe("This is the second reference transcript.");
  });
});

describe("LLM script adaptation — prompt content reaches the LLM with real context", () => {
  it("the request body's prompt carries the transcript, extracted hook, campaign name/platform, and matched format", async () => {
    process.env.OPENAI_API_KEY = "test-key";
    // Niche-pool pick so trendingFormatId gets stamped and a format lookup fires.
    h.listSources.mockResolvedValue([]);
    prismaMock.campaignRefreshLink.findMany.mockResolvedValue([]);
    prismaMock.trendVideo.findMany.mockResolvedValue([
      {
        id: "tv-1",
        caption: "cap",
        transcript: "Here is the trending transcript. It has a hook sentence first.",
        viewCount: 9000,
        postedAt: new Date("2026-07-12T00:00:00.000Z"),
        format: "  Street Interview  ",
      },
    ]);
    prismaMock.trendingFormatNiche.findMany.mockResolvedValue([
      { formatId: "format-abc", format: { name: "street interview" } },
    ]);
    prismaMock.trendingFormat.findMany.mockResolvedValue([
      { id: "format-abc", name: "Street Interview", description: "Ask strangers a spicy question." },
    ]);
    prismaMock.connectedAccount.findMany.mockResolvedValue([{ platform: "TIKTOK" }]);
    prismaMock.user.findMany.mockResolvedValue(oneCampaign({ nicheId: "niche-1" }));
    mockFetchSequence("ok");

    await runUltraScriptDrop(NOW);

    expect(prismaMock.trendingFormat.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["format-abc"] } } }),
    );
    expect(prismaMock.connectedAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "u1", campaignId: "camp-A" } }),
    );

    const fetchMock = global.fetch as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    const prompt = body.messages[0].content as string;

    expect(prompt).toContain("Here is the trending transcript. It has a hook sentence first.");
    expect(prompt).toContain("Here is the trending transcript."); // extracted hook (first sentence)
    expect(prompt).toContain("Alpha Launch"); // campaign name
    expect(prompt).toContain("Skincare routine tips for oily skin."); // campaign description
    expect(prompt).toContain("TIKTOK"); // platform, from connected accounts
    expect(prompt).toContain("Street Interview"); // matched format name
    expect(prompt).toContain("Ask strangers a spicy question."); // matched format description

    const data = prismaMock.scheduledPost.create.mock.calls[0][0].data;
    expect(data.trendingFormatId).toBe("format-abc"); // untouched by the LLM step
  });

  it("omits the format section when the pick has no matched format", async () => {
    process.env.OPENAI_API_KEY = "test-key";
    h.listSources.mockResolvedValue(
      oneVideoSource({ id: "v1", caption: "cap", transcript: "Plain reference transcript with no format match." }),
    );
    prismaMock.user.findMany.mockResolvedValue(oneCampaign());
    mockFetchSequence("ok");

    await runUltraScriptDrop(NOW);

    expect(prismaMock.trendingFormat.findMany).not.toHaveBeenCalled();
    const fetchMock = global.fetch as ReturnType<typeof vi.fn>;
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    const prompt = body.messages[0].content as string;
    expect(prompt).not.toContain("MATCHED FORMAT");
  });
});

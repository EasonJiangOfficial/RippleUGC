/**
 * lib/inspiration/format-discovery.ts — cost-dashboard metering (PR #898 S3)
 * on the OpenAI chat chokepoint. Exercised via the exported `nameFormatViaLLM`,
 * which drives the shared `meterFormatDiscoveryChat` helper that the structural-
 * dedup judge call site also uses. Fetch + meterUsage mocked; prisma stubbed
 * (unused by this path but imported at module load).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const meterUsageMock = vi.hoisted(() => vi.fn().mockResolvedValue({ ok: true }));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: meterUsageMock }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { nameFormatViaLLM, type ClusterCandidate } from "@/lib/inspiration/format-discovery";

const ORIGINAL_KEY = process.env.OPENAI_API_KEY;
const originalFetch = global.fetch;

function candidate(): ClusterCandidate {
  return {
    videoRefs: [],
    currentNicheId: "n1",
    experimentalNicheIds: [],
    avgCosineSimilarity: 0.9,
    centroid: [],
    topHooks: ["When I first tried this", "You won't believe what happened"],
    topVideosByViews: [],
    nicheDistribution: [],
  };
}

function okResponse(usage?: { prompt_tokens?: number; completion_tokens?: number }) {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ name: "Tier List", description: "Ranking things worst to best." }) } }],
      ...(usage ? { usage } : {}),
    }),
    { status: 200 },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  meterUsageMock.mockResolvedValue({ ok: true });
  process.env.OPENAI_API_KEY = "sk-test";
  global.fetch = vi.fn();
});

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = ORIGINAL_KEY;
  global.fetch = originalFetch;
});

describe("nameFormatViaLLM — cost-dashboard metering", () => {
  it("meters REAL prompt/completion tokens as exact under system:format-discovery-naming (openai/chat/gpt-4o-mini)", async () => {
    vi.mocked(global.fetch).mockResolvedValue(okResponse({ prompt_tokens: 150, completion_tokens: 25 }));

    const out = await nameFormatViaLLM(candidate(), "Fitness");
    expect(out).not.toBeNull();

    expect(meterUsageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        attributionKey: "system:format-discovery-naming",
        provider: "openai",
        operation: "chat",
        model: "gpt-4o-mini",
        unit: "input_token",
        quantity: 150,
        estimatedQty: false,
      }),
    );
    expect(meterUsageMock).toHaveBeenCalledWith(
      expect.objectContaining({ unit: "output_token", quantity: 25, estimatedQty: false }),
    );
    expect(meterUsageMock.mock.calls[0][0].occurredAt).toBeInstanceOf(Date);
  });

  it("falls back to a ~4-chars/token ESTIMATE (estimatedQty:true) for input when OpenAI omits usage, and books no output line", async () => {
    vi.mocked(global.fetch).mockResolvedValue(okResponse()); // no usage
    await nameFormatViaLLM(candidate(), "Fitness");
    // Only the input line is booked (completion_tokens undefined -> skipped).
    const inputCall = meterUsageMock.mock.calls.find((c) => c[0].unit === "input_token");
    const outputCall = meterUsageMock.mock.calls.find((c) => c[0].unit === "output_token");
    expect(inputCall?.[0].estimatedQty).toBe(true);
    expect(inputCall?.[0].quantity).toBeGreaterThan(0);
    expect(outputCall).toBeUndefined();
  });

  it("never meters when no API key is configured (no provider call made)", async () => {
    delete process.env.OPENAI_API_KEY;
    const out = await nameFormatViaLLM(candidate(), "Fitness");
    expect(out).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(meterUsageMock).not.toHaveBeenCalled();
  });

  it("never meters when the candidate has no hooks (no provider call attempted)", async () => {
    const c = candidate();
    c.topHooks = [];
    const out = await nameFormatViaLLM(c, "Fitness");
    expect(out).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(meterUsageMock).not.toHaveBeenCalled();
  });

  it("never meters on a non-2xx response (no successful provider charge to book) — both attempts fail", async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response("rate limited", { status: 429 }));
    const out = await nameFormatViaLLM(candidate(), "Fitness");
    expect(out).toBeNull();
    expect(meterUsageMock).not.toHaveBeenCalled();
  });

  it("a meterUsage failure does NOT break naming — a valid name is still returned (fail-open)", async () => {
    vi.mocked(global.fetch).mockResolvedValue(okResponse({ prompt_tokens: 10, completion_tokens: 5 }));
    meterUsageMock.mockResolvedValue({ ok: false, error: "db down" });
    const out = await nameFormatViaLLM(candidate(), "Fitness");
    expect(out).not.toBeNull();
    expect(out?.name).toBe("Tier List");
  });
});

/**
 * lib/ultra/__tests__/generate-script.test.ts — Ultra viral-script P2 (§3.3
 * LLM script adaptation).
 *
 * Exercises the PURE core (`buildScriptPrompt`, `parseScriptGenerationResponse`,
 * `formatGeneratedScript`) with zero network, then the one I/O function
 * (`generatePersonalizedScript`) with `global.fetch` mocked — same pattern
 * `lib/inspiration/__tests__/format-discovery-structural-dedup.test.ts` uses
 * for the house cheap-LLM call.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  buildScriptPrompt,
  parseScriptGenerationResponse,
  formatGeneratedScript,
  generatePersonalizedScript,
  hasOpenAIKey,
  MAX_LLM_GENERATIONS_PER_RUN,
  type ScriptGenerationInput,
  type ScriptGenerationOutput,
} from "@/lib/ultra/generate-script";

const originalOpenAiKey = process.env.OPENAI_API_KEY;
const originalFetch = global.fetch;

beforeEach(() => {
  process.env.OPENAI_API_KEY = "test-key";
  global.fetch = vi.fn();
});

afterEach(() => {
  process.env.OPENAI_API_KEY = originalOpenAiKey;
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

function baseInput(overrides: Partial<ScriptGenerationInput> = {}): ScriptGenerationInput {
  return {
    transcript: "Here's how I saved $500 this month using one simple trick.",
    hook: "Here's how I saved $500 this month.",
    format: null,
    campaign: {
      name: "Budget Hacks Q3",
      description: "Personal-finance tips for Gen Z.",
      platform: "TIKTOK",
      dailyVideos: 2,
    },
    ...overrides,
  };
}

function validOutput(overrides: Partial<ScriptGenerationOutput> = {}): ScriptGenerationOutput {
  return {
    hook: "Wait, you're STILL paying full price for this?",
    beats: ["Show the receipt.", "Reveal the trick.", "Explain why it works."],
    cta: "Follow for more money-saving hacks.",
    ...overrides,
    caption: overrides.caption ?? "I saved $500 with this one trick 💸",
  };
}

function mockOkResponse(content: string) {
  (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content } }] }),
    text: async () => "",
  });
}

// ─── Pure: buildScriptPrompt ────────────────────────────────────────────────

describe("buildScriptPrompt (pure)", () => {
  it("includes transcript, hook, campaign name, and platform", () => {
    const prompt = buildScriptPrompt(baseInput());
    expect(prompt).toContain("Here's how I saved $500 this month using one simple trick.");
    expect(prompt).toContain("Here's how I saved $500 this month.");
    expect(prompt).toContain("Budget Hacks Q3");
    expect(prompt).toContain("TIKTOK");
    expect(prompt).toContain("Videos per day: 2");
  });

  it("includes the campaign description when present", () => {
    const prompt = buildScriptPrompt(baseInput());
    expect(prompt).toContain("Personal-finance tips for Gen Z.");
  });

  it("omits a campaign-description line when the campaign has none", () => {
    const prompt = buildScriptPrompt(
      baseInput({ campaign: { name: "No Desc Campaign", description: null, platform: null, dailyVideos: 1 } }),
    );
    expect(prompt).not.toContain("Description: ");
    expect(prompt).toContain("No Desc Campaign");
  });

  it("omits a platform line when the campaign has none", () => {
    const prompt = buildScriptPrompt(
      baseInput({ campaign: { name: "X", description: null, platform: null, dailyVideos: 1 } }),
    );
    expect(prompt).not.toContain("Platform: ");
  });

  it("includes the matched format's name and description WHEN the pick came from a format", () => {
    const prompt = buildScriptPrompt(
      baseInput({ format: { name: "Would You Rather", description: "Viewers pick between two scenarios." } }),
    );
    expect(prompt).toContain("MATCHED FORMAT");
    expect(prompt).toContain("Would You Rather");
    expect(prompt).toContain("Viewers pick between two scenarios.");
  });

  it("has NO 'MATCHED FORMAT' section when the pick has no format", () => {
    const prompt = buildScriptPrompt(baseInput({ format: null }));
    expect(prompt).not.toContain("MATCHED FORMAT");
  });

  it("omits the hook line when extraction produced none", () => {
    const prompt = buildScriptPrompt(baseInput({ hook: null }));
    expect(prompt).not.toContain("Hook: ");
  });
});

// ─── Pure: parseScriptGenerationResponse ────────────────────────────────────

describe("parseScriptGenerationResponse (pure)", () => {
  it("accepts a fully valid payload", () => {
    const result = parseScriptGenerationResponse(validOutput());
    expect(result).not.toBeNull();
    expect(result?.cta).toBe("Follow for more money-saving hacks.");
  });

  it("rejects a payload missing the CTA field entirely", () => {
    const { cta, ...withoutCta } = validOutput();
    expect(parseScriptGenerationResponse(withoutCta)).toBeNull();
  });

  it("rejects an empty hook", () => {
    expect(parseScriptGenerationResponse(validOutput({ hook: "" }))).toBeNull();
    expect(parseScriptGenerationResponse(validOutput({ hook: "   " }))).toBeNull();
  });

  it("rejects wrong types (beats as a string instead of an array)", () => {
    const bad = { ...validOutput(), beats: "just one long paragraph" };
    expect(parseScriptGenerationResponse(bad)).toBeNull();
  });

  it("rejects an empty beats array", () => {
    expect(parseScriptGenerationResponse(validOutput({ beats: [] }))).toBeNull();
  });

  it("rejects a caption over 2200 characters", () => {
    expect(
      parseScriptGenerationResponse(validOutput({ caption: "x".repeat(2201) })),
    ).toBeNull();
  });

  it("rejects null/undefined/non-object input", () => {
    expect(parseScriptGenerationResponse(null)).toBeNull();
    expect(parseScriptGenerationResponse(undefined)).toBeNull();
    expect(parseScriptGenerationResponse("a string")).toBeNull();
    expect(parseScriptGenerationResponse(42)).toBeNull();
  });
});

// ─── Pure: formatGeneratedScript ────────────────────────────────────────────

describe("formatGeneratedScript (pure)", () => {
  it("renders hook, numbered beats, and CTA in order", () => {
    const text = formatGeneratedScript(validOutput());
    const hookIdx = text.indexOf("HOOK:");
    const beat1Idx = text.indexOf("1. Show the receipt.");
    const beat2Idx = text.indexOf("2. Reveal the trick.");
    const ctaIdx = text.indexOf("CTA:");
    expect(hookIdx).toBeGreaterThanOrEqual(0);
    expect(beat1Idx).toBeGreaterThan(hookIdx);
    expect(beat2Idx).toBeGreaterThan(beat1Idx);
    expect(ctaIdx).toBeGreaterThan(beat2Idx);
  });
});

// ─── I/O: generatePersonalizedScript ─────────────────────────────────────────

describe("generatePersonalizedScript — graceful degradation", () => {
  it("makes ZERO fetch calls and returns null when no OpenAI key is configured", async () => {
    delete process.env.OPENAI_API_KEY;
    const result = await generatePersonalizedScript(baseInput());
    expect(result).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("returns null when the HTTP call rejects (network error / timeout)", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("timeout"));
    const result = await generatePersonalizedScript(baseInput());
    expect(result).toBeNull();
  });

  it("returns null on a non-2xx HTTP response", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => "internal error",
    });
    const result = await generatePersonalizedScript(baseInput());
    expect(result).toBeNull();
  });

  it("returns null when the response has no message content", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{}] }),
      text: async () => "",
    });
    const result = await generatePersonalizedScript(baseInput());
    expect(result).toBeNull();
  });

  it("returns null when the content is not valid JSON", async () => {
    mockOkResponse("not json at all {{{");
    const result = await generatePersonalizedScript(baseInput());
    expect(result).toBeNull();
  });

  it("returns null when the parsed JSON fails schema validation (missing CTA)", async () => {
    const { cta, ...withoutCta } = validOutput();
    mockOkResponse(JSON.stringify(withoutCta));
    const result = await generatePersonalizedScript(baseInput());
    expect(result).toBeNull();
  });

  it("returns null when the parsed JSON has an empty hook", async () => {
    mockOkResponse(JSON.stringify(validOutput({ hook: "" })));
    const result = await generatePersonalizedScript(baseInput());
    expect(result).toBeNull();
  });

  it("succeeds and stamps the model + generatedAt on valid output", async () => {
    const now = new Date("2026-07-13T07:00:00.000Z");
    mockOkResponse(JSON.stringify(validOutput()));
    const result = await generatePersonalizedScript(baseInput(), now);
    expect(result).not.toBeNull();
    expect(result?.model).toBe("gpt-4o-mini");
    expect(result?.generatedAt).toBe(now);
    expect(result?.caption).toBe("I saved $500 with this one trick 💸");
    expect(result?.script).toContain("HOOK:");
    expect(result?.script).toContain("CTA:");
  });

  it("makes exactly one fetch call per invocation (no hidden retry storm)", async () => {
    mockOkResponse(JSON.stringify(validOutput()));
    await generatePersonalizedScript(baseInput());
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("hasOpenAIKey / MAX_LLM_GENERATIONS_PER_RUN", () => {
  it("hasOpenAIKey reflects the env var (trimmed, non-empty)", () => {
    process.env.OPENAI_API_KEY = "  ";
    expect(hasOpenAIKey()).toBe(false);
    process.env.OPENAI_API_KEY = "real-key";
    expect(hasOpenAIKey()).toBe(true);
  });

  it("MAX_LLM_GENERATIONS_PER_RUN is a generous, positive constant", () => {
    expect(MAX_LLM_GENERATIONS_PER_RUN).toBeGreaterThan(0);
    expect(MAX_LLM_GENERATIONS_PER_RUN).toBe(200);
  });
});

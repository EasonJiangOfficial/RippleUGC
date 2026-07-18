/**
 * lib/ultra/generate-script.ts — cost-dashboard metering (lib/usage/meter.ts)
 * on generatePersonalizedScript. Fetch + meterUsage are both mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const meterUsageMock = vi.hoisted(() => vi.fn().mockResolvedValue({ ok: true }));
vi.mock("@/lib/usage/meter", () => ({ meterUsage: meterUsageMock }));

import { generatePersonalizedScript, type ScriptGenerationInput } from "@/lib/ultra/generate-script";

const ORIGINAL_KEY = process.env.OPENAI_API_KEY;
const originalFetch = global.fetch;

beforeEach(() => {
  meterUsageMock.mockClear();
  meterUsageMock.mockResolvedValue({ ok: true });
  process.env.OPENAI_API_KEY = "sk-test";
  global.fetch = vi.fn();
});
afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = ORIGINAL_KEY;
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

function baseInput(): ScriptGenerationInput {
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
  };
}

function validLlmResponse(usage?: { prompt_tokens: number; completion_tokens: number }) {
  return {
    choices: [
      {
        message: {
          content: JSON.stringify({
            hook: "Wait, you're STILL paying full price?",
            beats: ["Show the receipt.", "Reveal the trick."],
            cta: "Follow for more.",
            caption: "Saved $500 with this trick",
          }),
        },
      },
    ],
    ...(usage ? { usage } : {}),
  };
}

describe("generatePersonalizedScript — cost-dashboard metering", () => {
  it("meters real prompt/completion tokens as exact when OpenAI reports usage, attributed to the given userId", async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      new Response(
        JSON.stringify(validLlmResponse({ prompt_tokens: 250, completion_tokens: 80 })),
        { status: 200 },
      ),
    );

    await generatePersonalizedScript(baseInput(), new Date(), "creator-42");

    expect(meterUsageMock).toHaveBeenCalledTimes(2); // input_token + output_token
    expect(meterUsageMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        attributionKey: "user:creator-42",
        userId: "creator-42",
        provider: "openai",
        operation: "chat",
        model: "gpt-4o-mini",
        unit: "input_token",
        quantity: 250,
        estimatedQty: false,
      }),
    );
    expect(meterUsageMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        unit: "output_token",
        quantity: 80,
        estimatedQty: false,
      }),
    );
  });

  it("falls back to system attribution when no userId is passed", async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      new Response(JSON.stringify(validLlmResponse({ prompt_tokens: 10, completion_tokens: 5 })), {
        status: 200,
      }),
    );

    await generatePersonalizedScript(baseInput());

    expect(meterUsageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        attributionKey: "system:ultra-script-generation",
        userId: null,
      }),
    );
  });

  it("estimates prompt tokens (estimatedQty:true) and never books an output_token row when usage is omitted", async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      new Response(JSON.stringify(validLlmResponse()), { status: 200 }),
    );

    await generatePersonalizedScript(baseInput(), new Date(), "creator-1");

    // Only ONE meterUsage call (input_token) — no real completion_tokens to book.
    expect(meterUsageMock).toHaveBeenCalledTimes(1);
    expect(meterUsageMock).toHaveBeenCalledWith(
      expect.objectContaining({ unit: "input_token", estimatedQty: true }),
    );
  });

  it("still meters even when the LLM content later fails schema validation (provider was already charged)", async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ garbage: true }) } }],
          usage: { prompt_tokens: 20, completion_tokens: 5 },
        }),
        { status: 200 },
      ),
    );

    const result = await generatePersonalizedScript(baseInput(), new Date(), "creator-1");

    expect(result).toBeNull(); // schema validation failed -> null (existing contract)
    expect(meterUsageMock).toHaveBeenCalledTimes(2); // but the charge was still real
  });

  it("never meters on a non-2xx HTTP response (no successful charge to book)", async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response("nope", { status: 500 }));

    const result = await generatePersonalizedScript(baseInput());

    expect(result).toBeNull();
    expect(meterUsageMock).not.toHaveBeenCalled();
  });

  it("never meters when no API key is configured (no provider call attempted)", async () => {
    delete process.env.OPENAI_API_KEY;

    const result = await generatePersonalizedScript(baseInput());

    expect(result).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(meterUsageMock).not.toHaveBeenCalled();
  });
});

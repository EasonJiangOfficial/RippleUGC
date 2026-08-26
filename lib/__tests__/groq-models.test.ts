/**
 * lib/groq-models — the permanent-vs-transient classifier and the fail-open
 * model-availability probe. Both exist because Groq retired
 * `llama-3.3-70b-versatile` and help chat died silently (2026-08-20).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  GROQ_CHAT_MODEL,
  REQUIRED_GROQ_MODELS,
  classifyGroqFailure,
  findRetiredGroqModels,
} from "@/lib/groq-models";
import { GROQ_WHISPER_MODEL } from "@/lib/groq-transcription";

/** The live 404 body Groq returns for a retired model. */
const MODEL_NOT_FOUND = JSON.stringify({
  error: {
    message: "The model `llama-3.3-70b-versatile` does not exist or you do not have access to it.",
    type: "invalid_request_error",
    code: "model_not_found",
  },
});
/** The live 401 body Groq returns for a rejected key. */
const INVALID_KEY = JSON.stringify({
  error: { message: "Invalid API Key", type: "invalid_request_error", code: "invalid_api_key" },
});

describe("classifyGroqFailure", () => {
  it("a retired model (404 model_not_found) is PERMANENT", () => {
    expect(classifyGroqFailure(404, MODEL_NOT_FOUND)).toBe("permanent");
  });

  it("model_not_found is PERMANENT even on a 400", () => {
    expect(classifyGroqFailure(400, MODEL_NOT_FOUND)).toBe("permanent");
  });

  it("a decommissioned model is PERMANENT", () => {
    const body = JSON.stringify({ error: { code: "model_decommissioned" } });
    expect(classifyGroqFailure(400, body)).toBe("permanent");
  });

  it("a rejected API key (401) is PERMANENT", () => {
    expect(classifyGroqFailure(401, INVALID_KEY)).toBe("permanent");
    expect(classifyGroqFailure(403, "forbidden")).toBe("permanent");
  });

  it("throttling (429) is TRANSIENT even with a permanent-looking code", () => {
    expect(classifyGroqFailure(429, "rate limit reached")).toBe("transient");
    expect(classifyGroqFailure(429, MODEL_NOT_FOUND)).toBe("transient");
  });

  it("provider-side faults (5xx) are TRANSIENT", () => {
    for (const s of [500, 502, 503, 504]) {
      expect(classifyGroqFailure(s, "upstream error")).toBe("transient");
    }
  });

  it("an unrecognised 4xx defaults to TRANSIENT rather than crying wolf", () => {
    expect(classifyGroqFailure(400, "not json at all")).toBe("transient");
    expect(classifyGroqFailure(422, JSON.stringify({ error: { code: "whatever" } }))).toBe(
      "transient",
    );
  });
});

describe("REQUIRED_GROQ_MODELS", () => {
  it("covers BOTH single points of failure: the chat model and Whisper", () => {
    expect(REQUIRED_GROQ_MODELS).toContain(GROQ_CHAT_MODEL);
    expect(REQUIRED_GROQ_MODELS).toContain(GROQ_WHISPER_MODEL);
  });

  it("is not pinned to the retired llama model", () => {
    expect(REQUIRED_GROQ_MODELS).not.toContain("llama-3.3-70b-versatile");
    expect(GROQ_CHAT_MODEL).not.toBe("llama-3.3-70b-versatile");
  });
});

describe("findRetiredGroqModels", () => {
  const ORIGINAL_KEY = process.env.GROQ_API_KEY;
  const originalFetch = global.fetch;

  function modelList(ids: string[]): Response {
    return new Response(JSON.stringify({ object: "list", data: ids.map((id) => ({ id })) }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  beforeEach(() => {
    process.env.GROQ_API_KEY = "gk-test";
    global.fetch = vi.fn();
  });

  afterEach(() => {
    if (ORIGINAL_KEY === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = ORIGINAL_KEY;
    global.fetch = originalFetch;
  });

  it("returns [] when every required model is served", async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      modelList([...REQUIRED_GROQ_MODELS, "some-other-model"]),
    );
    expect(await findRetiredGroqModels()).toEqual([]);
  });

  it("names exactly the models the account no longer serves", async () => {
    vi.mocked(global.fetch).mockResolvedValue(modelList([GROQ_WHISPER_MODEL, "allam-2-7b"]));
    expect(await findRetiredGroqModels()).toEqual([GROQ_CHAT_MODEL]);
  });

  it("FAILS OPEN (null) with no API key, and never calls the provider", async () => {
    delete process.env.GROQ_API_KEY;
    expect(await findRetiredGroqModels()).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("FAILS OPEN (null) on a non-OK list response", async () => {
    vi.mocked(global.fetch).mockResolvedValue(new Response("nope", { status: 500 }));
    expect(await findRetiredGroqModels()).toBeNull();
  });

  it("FAILS OPEN (null) on a network error", async () => {
    vi.mocked(global.fetch).mockRejectedValue(new Error("ECONNRESET"));
    expect(await findRetiredGroqModels()).toBeNull();
  });

  it("FAILS OPEN (null) on an unrecognised or empty payload, never 'everything is gone'", async () => {
    vi.mocked(global.fetch).mockResolvedValue(
      new Response(JSON.stringify({ data: "not an array" }), { status: 200 }),
    );
    expect(await findRetiredGroqModels()).toBeNull();

    vi.mocked(global.fetch).mockResolvedValue(modelList([]));
    expect(await findRetiredGroqModels()).toBeNull();
  });
});

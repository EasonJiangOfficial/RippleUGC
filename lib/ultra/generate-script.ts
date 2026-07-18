/**
 * Ultra viral-script P2 — LLM script adaptation.
 *
 * Between "pick the reference video" and "create the planner row" (see
 * `lib/ultra/script-drop.ts`), this module asks a cheap LLM to turn the
 * picked video's verbatim transcript into a PERSONALIZED shooting script +
 * suggested caption for the creator's own campaign — rather than dropping
 * the reference's raw words straight into the row.
 *
 * Mirrors the house cheap-LLM pattern from `lib/inspiration/format-discovery.ts`
 * (gpt-4o-mini, plain `fetch` against the REST API, zod-validated JSON
 * output) but is intentionally decoupled from the Inspiration pipeline's own
 * OpenAI helper (`lib/inspiration/openai.ts`, which is embeddings-only) — a
 * self-contained `hasOpenAIKey`/model constant here keeps this feature's
 * blast radius to itself.
 *
 * PURE core (`buildScriptPrompt`, `parseScriptGenerationResponse`,
 * `formatGeneratedScript`) is separated from the one I/O function
 * (`generatePersonalizedScript`) so the prompt/validation logic is
 * unit-testable without a network call.
 *
 * Graceful degradation is the hard requirement the caller depends on:
 * `generatePersonalizedScript` NEVER throws — no key, an HTTP error, a
 * timeout, malformed JSON, or zod-invalid output all resolve to `null`, and
 * `lib/ultra/script-drop.ts` falls back to its existing verbatim-transcript
 * behavior for that row when it sees `null`.
 */
import { z } from "zod";
import { meterUsage } from "@/lib/usage/meter";
import { userAttributionKey, systemAttributionKey } from "@/lib/usage/attribution";

// ─── Config ─────────────────────────────────────────────────────────────────

const LLM_MODEL = "gpt-4o-mini";
const LLM_BASE = "https://api.openai.com/v1";

/**
 * Hard cap on LLM generations attempted in a single `runUltraScriptDrop`
 * call (across every creator/campaign in that run). The deficit already
 * naturally bounds how many rows a run can create, but this is a second,
 * explicit safety net so a runaway deficit (e.g. a data bug inflating
 * `dailyVideos`) can't fan out unbounded LLM calls. Generous by design —
 * over-cap picks fall back to verbatim, they are never skipped entirely.
 * Overridable per-call (see `runUltraScriptDrop`'s `opts`) for tests.
 */
export const MAX_LLM_GENERATIONS_PER_RUN = 200;

/** True when an OpenAI key is configured for this feature. */
export function hasOpenAIKey(): boolean {
  return Boolean(process.env.OPENAI_API_KEY?.trim());
}

// ─── Public shapes ──────────────────────────────────────────────────────────

export interface ScriptGenerationFormat {
  readonly name: string;
  readonly description: string;
}

export interface ScriptGenerationCampaign {
  readonly name: string;
  readonly description: string | null;
  /** Comma-joined connected-account platform(s), or null when unknown/none. */
  readonly platform: string | null;
  readonly dailyVideos: number;
}

export interface ScriptGenerationInput {
  /** The picked reference video's transcript (or caption, if no transcript). */
  readonly transcript: string;
  /** Extracted opening line — null when neither transcript nor caption yields one. */
  readonly hook: string | null;
  /** The matched TrendingFormat, when this pick came from a format. Null otherwise. */
  readonly format: ScriptGenerationFormat | null;
  readonly campaign: ScriptGenerationCampaign;
}

const scriptGenerationOutputSchema = z.object({
  hook: z.string().trim().min(1).max(300),
  beats: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
  cta: z.string().trim().min(1).max(300),
  caption: z.string().trim().min(1).max(2200),
});

export type ScriptGenerationOutput = z.infer<typeof scriptGenerationOutputSchema>;

export interface GeneratedScript {
  /** Formatted hook + beat-by-beat body + CTA, ready for the `script` field. */
  readonly script: string;
  /** Suggested caption, ready for the `description` field (caller still strips hashtags). */
  readonly caption: string;
  readonly model: string;
  readonly generatedAt: Date;
}

// ─── Pure: prompt build ─────────────────────────────────────────────────────

/**
 * Build the LLM prompt. Pure — no I/O, no randomness (aside from what the
 * caller passes in), so this is fully unit-testable on its own.
 */
export function buildScriptPrompt(input: ScriptGenerationInput): string {
  const lines: string[] = [
    "You are writing a personalized short-form video shooting script for a content creator, adapting a proven high-performing reference video into their own words for a specific campaign.",
    "",
    "CAMPAIGN CONTEXT",
    `Name: ${input.campaign.name}`,
  ];
  if (input.campaign.description) {
    lines.push(`Description: ${input.campaign.description}`);
  }
  if (input.campaign.platform) {
    lines.push(`Platform: ${input.campaign.platform}`);
  }
  lines.push(`Videos per day: ${input.campaign.dailyVideos}`);
  lines.push("");

  if (input.format) {
    lines.push("MATCHED FORMAT");
    lines.push(`Name: ${input.format.name}`);
    lines.push(`Description: ${input.format.description}`);
    lines.push("");
  }

  lines.push("REFERENCE VIDEO");
  if (input.hook) {
    lines.push(`Hook: ${input.hook}`);
  }
  lines.push("Transcript:");
  lines.push(input.transcript);
  lines.push("");

  lines.push(
    "Adapt this into a NEW shooting script the creator can film themselves. Keep the mechanic/structure that made the reference work, but personalize the wording, examples, and tone for THIS campaign — it must not read as a verbatim copy. Output ONLY a JSON object with these fields:",
  );
  lines.push(
    JSON.stringify(
      {
        hook: "the opening line, at most 300 characters",
        beats: ["beat-by-beat body, in order, each a short direction or line"],
        cta: "the closing call-to-action, at most 300 characters",
        caption: "a suggested post caption, at most 2200 characters",
      },
      null,
      2,
    ),
  );
  lines.push("Return ONLY the JSON — no markdown fences, no commentary.");
  return lines.join("\n");
}

// ─── Pure: response validation ──────────────────────────────────────────────

/**
 * Validate a parsed JSON payload against the script-generation contract.
 * Pure — returns `null` on any schema violation (missing CTA, wrong types,
 * empty hook, etc.) rather than throwing, so callers can treat it exactly
 * like every other fallback trigger.
 */
export function parseScriptGenerationResponse(
  raw: unknown,
): ScriptGenerationOutput | null {
  const validated = scriptGenerationOutputSchema.safeParse(raw);
  return validated.success ? validated.data : null;
}

/**
 * Format a validated LLM output into the plain-text shape the planner
 * slideout renders (whitespace-pre-wrap) — hook, numbered beats, CTA.
 */
export function formatGeneratedScript(output: ScriptGenerationOutput): string {
  const beatLines = output.beats.map((beat, i) => `${i + 1}. ${beat}`).join("\n");
  return [`HOOK: ${output.hook}`, "", beatLines, "", `CTA: ${output.cta}`].join("\n");
}

// ─── I/O: the one network call ──────────────────────────────────────────────

/**
 * Ask gpt-4o-mini to adapt the reference video into a personalized shooting
 * script + caption for this campaign. Returns `null` — NEVER throws — when:
 *   - no OpenAI key is configured (zero fetch calls in that case),
 *   - the HTTP call fails or times out (30s, matching format-discovery.ts),
 *   - the response has no usable content,
 *   - the content isn't valid JSON, or
 *   - the parsed JSON fails `scriptGenerationOutputSchema` validation.
 *
 * Callers (script-drop.ts) treat `null` as "fall back to verbatim transcript
 * for this row" — this function's job is only to attempt personalization,
 * never to decide what happens when it can't.
 */
export async function generatePersonalizedScript(
  input: ScriptGenerationInput,
  now: Date = new Date(),
  /**
   * The creator whose campaign this generation is FOR — cost-dashboard
   * attribution (lib/usage/meter.ts). Undefined falls back to a system
   * attribution key rather than guessing/inventing a user.
   */
  userId?: string,
): Promise<GeneratedScript | null> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) return null;

  const prompt = buildScriptPrompt(input);
  // Captured BEFORE the provider call (cost-dashboard meter.ts contract).
  const occurredAt = new Date();

  try {
    const res = await fetch(`${LLM_BASE}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: LLM_MODEL,
        temperature: 0.6,
        response_format: { type: "json_object" },
        messages: [{ role: "user", content: prompt }],
      }),
      signal: AbortSignal.timeout(30_000),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.warn(
        `[generate-script] generatePersonalizedScript HTTP ${res.status}: ${detail.slice(0, 200)}`,
      );
      return null;
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    // Meter right after a successful HTTP response — the provider was
    // charged the moment it returned 2xx, independent of whether the
    // content later fails JSON/schema validation below.
    const attributionKey = userId
      ? userAttributionKey(userId)
      : systemAttributionKey("ultra-script-generation");
    const promptTokens = json.usage?.prompt_tokens;
    const completionTokens = json.usage?.completion_tokens;
    await meterUsage({
      attributionKey,
      userId: userId ?? null,
      occurredAt,
      provider: "openai",
      operation: "chat",
      model: LLM_MODEL,
      unit: "input_token",
      quantity: promptTokens ?? Math.ceil(prompt.length / 4),
      estimatedQty: promptTokens === undefined,
    });
    if (completionTokens !== undefined) {
      await meterUsage({
        attributionKey,
        userId: userId ?? null,
        occurredAt,
        provider: "openai",
        operation: "chat",
        model: LLM_MODEL,
        unit: "output_token",
        quantity: completionTokens,
        estimatedQty: false,
      });
    }

    const content = json.choices?.[0]?.message?.content;
    if (!content) {
      console.warn("[generate-script] generatePersonalizedScript: empty LLM content");
      return null;
    }

    const parsed = JSON.parse(content) as unknown;
    const validated = parseScriptGenerationResponse(parsed);
    if (!validated) {
      console.warn(
        "[generate-script] generatePersonalizedScript: LLM output failed schema validation",
      );
      return null;
    }

    return {
      script: formatGeneratedScript(validated),
      caption: validated.caption,
      model: LLM_MODEL,
      generatedAt: now,
    };
  } catch (err) {
    console.warn(
      "[generate-script] generatePersonalizedScript threw:",
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

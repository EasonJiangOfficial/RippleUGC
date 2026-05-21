/**
 * Format classification — assigns a short, human-readable UGC format label to
 * a trend video (e.g. "Day in the life", "POV hook", "Product unboxing",
 * "Talking head review").
 *
 * Primary path: a single cheap Claude call constrained to a known label set.
 * Fallback: a keyword heuristic over the hook/caption — used when there is no
 * Anthropic key or the LLM call fails, so enrichment never blocks on it.
 */
import { callClaude, hasAnthropicKey } from "./anthropic";

/** The canonical UGC format vocabulary the classifier picks from. */
export const KNOWN_FORMATS = [
  "Talking head review",
  "Day in the life",
  "POV hook",
  "Product unboxing",
  "Tutorial / how-to",
  "Before and after",
  "Storytime",
  "Listicle / tips",
  "Get ready with me",
  "Trend / challenge",
  "Voiceover demo",
  "Street interview",
] as const;

export type KnownFormat = (typeof KNOWN_FORMATS)[number];

export interface ClassifyInput {
  hook: string | null;
  caption: string | null;
  transcript: string | null;
}

/**
 * Heuristic format classifier — pure, keyword-based, no I/O. Used as the
 * fallback when the LLM is unavailable. Returns a KNOWN_FORMATS label or
 * `null` if nothing matches confidently.
 */
export function heuristicFormat(input: ClassifyInput): string | null {
  const haystack = [input.hook, input.caption, input.transcript]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  if (!haystack.trim()) return null;

  // Ordered rules — first match wins, so put the most specific cues first.
  const rules: Array<{ format: KnownFormat; cues: RegExp }> = [
    { format: "Product unboxing", cues: /\bunbox|just arrived|came in the mail\b/ },
    { format: "Before and after", cues: /\bbefore and after|before & after|transformation\b/ },
    { format: "Get ready with me", cues: /\bgrwm|get ready with me\b/ },
    { format: "Day in the life", cues: /\bday in (my|the) life|ditl\b/ },
    { format: "POV hook", cues: /\bpov\b|point of view/ },
    { format: "Tutorial / how-to", cues: /\bhow to\b|how i\b|tutorial|step by step/ },
    { format: "Storytime", cues: /\bstory ?time|let me tell you|so this happened/ },
    { format: "Listicle / tips", cues: /\b\d+ (tips|ways|reasons|things)\b|top \d+/ },
    { format: "Street interview", cues: /\binterview|i asked \d+|asked strangers/ },
    { format: "Trend / challenge", cues: /\bchallenge|trend|trending sound\b/ },
    { format: "Talking head review", cues: /\breview|honest opinion|i tried|tested\b/ },
  ];

  for (const rule of rules) {
    if (rule.cues.test(haystack)) return rule.format;
  }
  return "Voiceover demo"; // generic default when there is content but no cue
}

/** Normalise an LLM answer onto the KNOWN_FORMATS set (case-insensitive). */
export function normalizeFormatLabel(raw: string): string | null {
  const cleaned = raw.trim().replace(/^["'`]+|["'`.]+$/g, "").trim();
  if (!cleaned) return null;
  const match = KNOWN_FORMATS.find(
    (f) => f.toLowerCase() === cleaned.toLowerCase(),
  );
  return match ?? null;
}

/**
 * Classify a video's format. Tries Claude first (constrained to KNOWN_FORMATS),
 * falls back to the heuristic on any failure. Returns `null` only when there
 * is genuinely no content to classify.
 */
export async function classifyFormat(input: ClassifyInput): Promise<string | null> {
  const hasContent = Boolean(
    input.hook?.trim() || input.caption?.trim() || input.transcript?.trim(),
  );
  if (!hasContent) return null;

  if (!hasAnthropicKey()) return heuristicFormat(input);

  try {
    const formatList = KNOWN_FORMATS.map((f) => `- ${f}`).join("\n");
    const result = await callClaude({
      maxTokens: 20,
      system: [
        {
          type: "text",
          text:
            "You classify short-form UGC videos into one content format. " +
            "Reply with EXACTLY ONE label from this list, nothing else:\n" +
            formatList,
          cache_control: { type: "ephemeral" },
        },
      ],
      messages: [
        {
          role: "user",
          content:
            `Hook: ${input.hook ?? "(none)"}\n` +
            `Caption: ${(input.caption ?? "(none)").slice(0, 600)}\n` +
            `Transcript: ${(input.transcript ?? "(none)").slice(0, 1500)}`,
        },
      ],
    });
    return normalizeFormatLabel(result.text) ?? heuristicFormat(input);
  } catch (err) {
    console.warn(
      "[classify] LLM classification failed, using heuristic:",
      err instanceof Error ? err.message : String(err),
    );
    return heuristicFormat(input);
  }
}

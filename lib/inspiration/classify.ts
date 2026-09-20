/**
 * Format classification — assigns a short, human-readable UGC format label to
 * a trend video (e.g. "Day in the life", "POV hook", "Product unboxing",
 * "Talking head review").
 *
 * Pure keyword heuristic over the hook/caption/transcript — no LLM, no I/O,
 * no cost. Classification runs once per ingested video, which is far too
 * high-volume to spend a Claude subscription quota on; the heuristic is the
 * sole path.
 */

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
 * Heuristic format classifier — pure, keyword-based, no I/O. Returns a
 * KNOWN_FORMATS label, or `null` only when there is genuinely no content to
 * classify.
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
    { format: "Listicle / tips", cues: /\b\d+ (tips|ways|reasons|things|websites|sites|apps|tools)\b|top \d+|top (one|two|three|four|five|six|seven|eight|nine|ten)\b/ },
    { format: "Street interview", cues: /\binterview|i asked \d+|asked strangers/ },
    { format: "Trend / challenge", cues: /\bchallenge|trend|trending sound\b/ },
    { format: "Talking head review", cues: /\breview|honest opinion|i tried|tested\b/ },
  ];

  for (const rule of rules) {
    if (rule.cues.test(haystack)) return rule.format;
  }
  return "Voiceover demo"; // generic default when there is content but no cue
}

/** Normalise a raw label string onto the KNOWN_FORMATS set (case-insensitive). */
export function normalizeFormatLabel(raw: string): string | null {
  const cleaned = raw.trim().replace(/^["'`]+|["'`.]+$/g, "").trim();
  if (!cleaned) return null;
  const match = KNOWN_FORMATS.find(
    (f) => f.toLowerCase() === cleaned.toLowerCase(),
  );
  return match ?? null;
}

/**
 * Classify a video's format. Pure heuristic — returns a KNOWN_FORMATS label,
 * or `null` only when there is genuinely no content to classify.
 *
 * Async-shaped for API stability with callers that `await` it (the previous
 * implementation did a network LLM call); no I/O happens here.
 */
export async function classifyFormat(input: ClassifyInput): Promise<string | null> {
  return heuristicFormat(input);
}

/**
 * Row titles for the planner.
 *
 * The Auto Poster redesign's loudest single complaint was the wall of rows
 * reading `(untitled)` — "the page's most repeated visual element is an empty
 * state pretending to be content" (PRD §1). D-Q30 settles it: **never render
 * "(untitled)"**; derive a title from the filename or caption instead.
 *
 * Precedence, best signal first:
 *   1. The caption the creator wrote  — what they'd call it themselves.
 *   2. The attached video's FILENAME  — for Drive/auto-imported rows the
 *      caption is often empty but the filename is meaningful
 *      ("grwm-hook-test-v2.mp4").
 *   3. The reference video's title    — a Plan-path row that has a reference
 *      but no caption yet still has a name.
 *   4. A neutral placeholder          — never the word "untitled".
 *
 * Pure and DOM-free so it is trivially unit-testable.
 */

/** Shown when a row genuinely carries no signal at all. Never "(untitled)". */
export const UNNAMED_POST_TITLE = "New video";

/** Longest title we render before ellipsising. */
const MAX_TITLE_LENGTH = 80;

export interface TitleablePost {
  readonly description?: string | null;
  readonly video?: { readonly filename?: string | null } | null;
  readonly referenceVideoSnapshot?: unknown;
}

/** First non-empty line, trimmed. Null when there isn't one. */
function firstNonEmptyLine(text: string | null | undefined): string | null {
  if (!text) return null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line) return line;
  }
  return null;
}

/**
 * Strip a trailing media extension and swap separators for spaces, so
 * `grwm-hook_test.v2.mp4` reads as `grwm hook test.v2` rather than as a path.
 * Anything that doesn't look like a filename passes through untouched.
 */
function humanizeFilename(filename: string | null | undefined): string | null {
  const trimmed = filename?.trim();
  if (!trimmed) return null;
  const withoutExt = trimmed.replace(
    /\.(mp4|mov|m4v|webm|avi|mkv|mpe?g|wmv|flv|3gp)$/i,
    "",
  );
  const humanized = withoutExt.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return humanized || null;
}

/** Title carried on a reference-video snapshot, when the shape matches. */
function referenceSnapshotTitle(snapshot: unknown): string | null {
  if (!snapshot || typeof snapshot !== "object") return null;
  const title = (snapshot as { title?: unknown }).title;
  return typeof title === "string" ? firstNonEmptyLine(title) : null;
}

function clamp(title: string): string {
  return title.length > MAX_TITLE_LENGTH
    ? `${title.slice(0, MAX_TITLE_LENGTH)}…`
    : title;
}

/**
 * The row's display title. Always a non-empty, human-readable string — this
 * function is the single reason `(untitled)` can no longer reach the screen.
 */
export function derivePostTitle(post: TitleablePost): string {
  const fromCaption = firstNonEmptyLine(post.description);
  if (fromCaption) return clamp(fromCaption);

  const fromFilename = humanizeFilename(post.video?.filename);
  if (fromFilename) return clamp(fromFilename);

  const fromReference = referenceSnapshotTitle(post.referenceVideoSnapshot);
  if (fromReference) return clamp(fromReference);

  return UNNAMED_POST_TITLE;
}

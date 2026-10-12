/**
 * Hashtag fields (a deal's default hashtags, a post's hashtags) hold #hashtags
 * AND @mentions in one free-text string. Only #hashtags count toward the cap;
 * @mentions tag accounts and never count (owner, 2026-10-12: "allow me to put
 * @ and hashtags, @ dont count towards the 5 hashtags").
 *
 * One rule for every editor, validator and normaliser, so a field the UI
 * accepts is never rejected or rewritten by an API.
 */

export const MAX_HASHTAGS = 5;

function tokens(value: string): string[] {
  return value.split(/\s+/).filter((t) => t.length > 0);
}

const isHashtag = (t: string): boolean => t.length > 1 && t.startsWith("#");
const isMention = (t: string): boolean => t.length > 1 && t.startsWith("@");

/** Number of `#tag` tokens. @mentions and plain words are not counted. */
export function countHashtags(value: string): number {
  return tokens(value).filter(isHashtag).length;
}

/** The `#tag` and `@mention` tokens, in the order typed (for chips/summaries). */
export function tagTokens(value: string | null | undefined): string[] {
  return tokens(value ?? "").filter((t) => isHashtag(t) || isMention(t));
}

/**
 * Normalise a tag field for saving: a bare word gets a leading "#", an
 * @mention stays exactly as typed, a lone "#" or "@" is dropped, and only the
 * first `max` hashtags are kept. @mentions are never dropped. Order is kept.
 * Returns null when nothing is left.
 */
export function normalizeTags(
  value: string,
  max: number = MAX_HASHTAGS,
): string | null {
  const out: string[] = [];
  let hashtags = 0;
  for (const t of tokens(value)) {
    if (t === "#" || t === "@") continue;
    if (t.startsWith("@")) {
      out.push(t);
      continue;
    }
    if (hashtags >= max) continue;
    out.push(t.startsWith("#") ? t : `#${t}`);
    hashtags += 1;
  }
  return out.length > 0 ? out.join(" ") : null;
}

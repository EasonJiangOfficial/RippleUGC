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

/**
 * "#@name" is an @mention that an older save rewrote (brand/admin routes once
 * #-prefixed every token). Read it as the mention it was typed as.
 */
const asMention = (t: string): string | null => {
  if (t.length > 1 && t.startsWith("@")) return t;
  if (t.length > 2 && t.startsWith("#@")) return t.slice(1);
  return null;
};

/** A token holding a "#" followed by text, the old `/#\S+/g` rule, unless it is
 *  a mention. Keeps "x#f" counted, as the APIs always did. */
const countsAsHashtag = (t: string): boolean =>
  asMention(t) === null && /#\S/.test(t);

/** Number of hashtags. @mentions and plain words are never counted. */
export function countHashtags(value: string): number {
  return tokens(value).filter(countsAsHashtag).length;
}

/** The `#tag` and `@mention` tokens, in the order typed (for chips/summaries). */
export function tagTokens(value: string | null | undefined): string[] {
  return tokens(value ?? "")
    .map((t) => asMention(t) ?? t)
    .filter((t) => t.length > 1 && (t.startsWith("#") || t.startsWith("@")));
}

/**
 * Normalise a tag field for saving: a bare word gets a leading "#", an
 * @mention stays exactly as typed (an old "#@name" is repaired to "@name"), a
 * lone "#" or "@" is dropped, and only the first `max` hashtags are kept.
 * @mentions are never dropped. Order is kept.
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
    const mention = asMention(t);
    if (mention !== null) {
      out.push(mention);
      continue;
    }
    if (hashtags >= max) continue;
    out.push(t.startsWith("#") ? t : `#${t}`);
    hashtags += 1;
  }
  return out.length > 0 ? out.join(" ") : null;
}

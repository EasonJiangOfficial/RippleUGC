/**
 * Compose an org name with the category word a heading puts after it.
 *
 * The community dashboard renders `{orgName} community`. The org is called
 * "Ripple Community", so the heading read **"Ripple Community community"** in
 * both themes at every width. The brand dashboard has the identical shape
 * (`{orgName} analytics`) and duplicates the same way for any org whose name
 * ends in "Analytics" — so this is the shared composition, not a one-string
 * typo, and both call sites use it.
 *
 * The rule: drop the suffix when the name already ends with that word. Matched
 * on a WORD boundary and case-insensitively, so "Ripple Community" loses it and
 * "Ripple Communityhub" keeps it.
 *
 * Fixing the composition, never the org name — the name is the customer's.
 */
export function headingSuffix(
  orgName: string | null | undefined,
  noun: string,
): string | null {
  const name = (orgName ?? "").trim().toLowerCase();
  const word = noun.trim().toLowerCase();
  if (!word) return null;
  return name === word || name.endsWith(` ${word}`) ? null : noun;
}

/**
 * Collapse empty / whitespace-only copy so public portfolio layout can skip
 * reserved holes (bio, headline, email).
 *
 * Callers: components/marketplace/CreatorProfileView.tsx (header + About),
 * lib/marketplace/profile.ts (publicEmail / bio), and
 * lib/marketplace/__tests__/visible-text.test.ts.
 */
export function visibleText(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function hasVisibleBio(value: string | null | undefined): boolean {
  return visibleText(value) != null;
}

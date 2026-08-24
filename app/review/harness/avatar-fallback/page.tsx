import { notFound } from "next/navigation";

import { AvatarFallbackHarness } from "./AvatarFallbackHarness";

/**
 * Visual-verification harness — AVATAR FALLBACK + LEADERBOARD "VIEW AS".
 *
 * Owner reports, 2026-08-24:
 *   1. "fix the profile pictures loading in" — a picture that fails to load
 *      painted the browser's broken-image glyph, while a member with NO
 *      picture in the same list showed a clean letter. The three states must
 *      all look deliberate and none may show a glyph.
 *   2. "view as should be in the card near your name not after the row
 *      finishes and added to the end" — the control sat OUTSIDE the row card,
 *      floating in the page gutter.
 *
 * `?theme=dark` wraps the page in `.dark` SERVER-SIDE. That matters: a
 * post-load `classList.add("dark")` is reverted by the theme provider on boot,
 * so a "dark" screenshot taken that way is really a light one.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 * It holds no data and makes no query.
 */
export default async function AvatarFallbackHarnessPage({
  searchParams,
}: {
  // Next 16: searchParams is a Promise and must be awaited.
  searchParams?: Promise<{ theme?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const params = await searchParams;
  return <AvatarFallbackHarness dark={params?.theme === "dark"} />;
}

import { notFound } from "next/navigation";

import { DeadOpacityHarness } from "./DeadOpacityHarness";

/**
 * Visual-verification harness — OPACITY MODIFIER ON AN ARBITRARY `var()`.
 *
 * Tailwind emits NO rule for `bg-[var(--x)]/N`: it cannot know an arbitrary
 * value is a colour, so the class name lands on the element and the style is
 * simply absent. Thirty of these were live across nineteen files. Case 9 is
 * the one to look at first: it is not a missing colour but a WRONG one, and it
 * left dark-mode header text at roughly 1.6:1.
 *
 * Every row below renders the SAME markup twice. The right column carries the
 * `color-mix` respelling verbatim from the file it was fixed in. The left
 * column carries that file's class list MINUS the dead tokens, which is
 * exactly what the browser painted while the rule was missing — see the note
 * in ./DeadOpacityHarness.tsx for why that is more faithful than pasting the
 * dead string back in.
 *
 * `?theme=dark` wraps the page in `.dark` SERVER-SIDE. That matters: a
 * post-load `classList.add("dark")` is reverted by the theme provider on boot,
 * so a "dark" screenshot taken that way is really a light one.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 * It holds no data and makes no query.
 */
export default async function DeadOpacityHarnessPage({
  searchParams,
}: {
  // Next 16: searchParams is a Promise and must be awaited.
  searchParams?: Promise<{ theme?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const params = await searchParams;
  return <DeadOpacityHarness dark={params?.theme === "dark"} />;
}

import { notFound } from "next/navigation";

import { LoadingMarkHarness } from "./LoadingMarkHarness";

/**
 * Visual-verification harness — THE LOADING MARK.
 *
 * `/design-lab/loader` is behind auth, so it cannot be photographed by a
 * headless capture. This route is public (every `/review/harness/*` route is)
 * and renders the SHIPPED `RippleLoader` — never a copy — at the sizes that
 * matter: 12/14/16px is ~100 of the call sites, 96px is the bounded page gate
 * the owner screenshotted.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 * It holds no data and makes no query.
 */
export default function LoadingMarkHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <LoadingMarkHarness />;
}

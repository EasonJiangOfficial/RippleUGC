import { notFound } from "next/navigation";

import {
  DriveDealPicker,
  type DriveDealPickerWorld,
} from "@/e2e/visual/harness-components/DriveDealPicker";

/**
 * ⚠️ THE LIST IS SPELLED HERE, not imported. `DriveDealPicker.tsx` is a
 * "use client" module, so a server component importing a plain `const` from it
 * receives a client-reference proxy rather than the array — `.includes` is then
 * not a function and the page renders the error boundary. Only the component
 * export is meant to cross that boundary.
 */
const WORLDS: readonly DriveDealPickerWorld[] = ["missing", "set", "multiple"];

/**
 * Visual-verification harness — the Drive panel's UGC Deal picker, its default
 * hashtag gate and its caption control, rendered from the REAL
 * `components/posts/DriveAutoPostSettings.tsx` against stubbed transport. See
 * `e2e/visual/README.md` for how this is captured and why it exists.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`.
 *
 * `?world=missing|set` — the panel is DESIGNED to behave differently in each
 * (Connect blocked with a reason / everything live), so one screenshot proves
 * nothing about the other.
 */
export default async function DriveDealPickerHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ world?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const { world } = await searchParams;
  const name = (WORLDS as readonly string[]).includes(world ?? "")
    ? (world as DriveDealPickerWorld)
    : "missing";

  return <DriveDealPicker world={name} />;
}

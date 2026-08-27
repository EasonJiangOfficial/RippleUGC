import { notFound } from "next/navigation";

import { EditorEarningsHarness } from "./EditorEarningsHarness";

/**
 * Visual-verification harness for the EDITOR earnings page, redesigned
 * 2026-08-27. `?case=populated|empty|blocked`.
 *
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this tree only exists under
 * `next dev`. The harness stubs `window.fetch`, so nothing here can reach the
 * database either.
 */
const CASES = ["populated", "empty", "blocked"] as const;

export default async function EditorEarningsHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const raw = (await searchParams).case;
  const kase = (CASES as readonly string[]).includes(raw ?? "")
    ? (raw as string)
    : "populated";
  return <EditorEarningsHarness kase={kase} />;
}

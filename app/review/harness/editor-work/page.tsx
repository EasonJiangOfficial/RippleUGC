import { notFound } from "next/navigation";

import { EditorWorkHarness } from "./EditorWorkHarness";

/**
 * Visual-verification harness for /editor/jobs — specifically the two panels
 * that had NEVER RENDERED IN PRODUCTION before 2026-08-27:
 * `EditorClaimedJobsPanel` and `EditorDeliveredJobsPanel` were exported by
 * EditorMarketplaceBoard and mounted by nothing (their docblocks pointed at
 * `/editor/queue`, a route that does not exist).
 *
 * Gated out of production. Fixture only, no fetch.
 *
 * ?case=claimed | delivered | both | empty   (default: both)
 * ?theme=dark applies `.dark` SERVER-SIDE — a post-load `classList.add("dark")`
 * is reverted on boot and the "dark" capture comes out light.
 */
export default async function EditorWorkHarnessPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  return (
    <EditorWorkHarness
      variant={one(params?.case) ?? "both"}
      dark={one(params?.theme) === "dark"}
    />
  );
}

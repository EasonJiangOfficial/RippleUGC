import { notFound } from "next/navigation";

import { EditorDashboardHarness } from "./EditorDashboardHarness";

/**
 * Visual-verification harness for the redesigned editor dashboard.
 *
 * ⛔ GATED OUT OF PRODUCTION, AND THAT IS WHY THE DEMO DATA LIVES HERE RATHER
 * THAN BEHIND A FLAG IN `EditorDashboardView`. Owner, 2026-08-27: *"redesign
 * the dashboard components also load in fake data so I can see how it looks"*.
 * A flag in production code is one bad boolean away from showing a real editor
 * invented numbers about their own pay; a route that 404s in production
 * cannot. `EditorDashboardView` already exposes `initialData` for exactly this
 * ("Optional injected data for tests / storybook"), so no production file
 * changes at all.
 *
 * ?case=empty | typical | heavy | org      (default: typical)
 * ?theme=dark applies `.dark` SERVER-SIDE — a post-load `classList.add("dark")`
 * is reverted on boot and the "dark" capture comes out light.
 */
export default async function EditorDashboardHarnessPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  return (
    <EditorDashboardHarness
      variant={one(params?.case) ?? "typical"}
      dark={one(params?.theme) === "dark"}
    />
  );
}

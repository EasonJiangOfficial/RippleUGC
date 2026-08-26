import { notFound } from "next/navigation";

import { DashboardEmptyShells } from "./DashboardEmptyShells";

/**
 * Visual-verification harness — the tall EMPTY shells on the creator
 * Analytics page that the chart-kit empty-state collapse never reached.
 *
 * `?theme=dark` wraps the page in `.dark` SERVER-SIDE. That matters: a
 * post-load `classList.add("dark")` is reverted by the theme provider on
 * boot, so a "dark" screenshot taken that way is really a light one.
 * `?state=populated` renders the same components with data, to prove nothing
 * real was collapsed.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 * It holds no data and makes no query.
 */
export default async function DashboardEmptyShellsHarnessPage({
  searchParams,
}: {
  // Next 16: searchParams is a Promise and must be awaited.
  searchParams?: Promise<{ theme?: string; state?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const params = await searchParams;
  return (
    <DashboardEmptyShells
      dark={params?.theme === "dark"}
      populated={params?.state === "populated"}
    />
  );
}

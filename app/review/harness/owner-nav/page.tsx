import { notFound } from "next/navigation";
import {
  OwnerNavSidebar,
  type OwnerNavSeat,
} from "@/e2e/visual/harness-components/OwnerNavSidebar";

/**
 * Visual-verification harness — the sidebar for the 2026-08-18 owner-nav
 * report (staff nav for a seat-holding creator, the merged program sections,
 * and the community Settings row).
 *
 * `?seat=OWNER|EDITOR|NONE`, `?theme=light|dark`, `?collapsed=1`.
 *
 * Gated out of production builds: this route only renders under `next dev`,
 * and it ships stubbed fixture data only — never a live query.
 */
export default async function OwnerNavHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ seat?: string; theme?: string; collapsed?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const sp = await searchParams;
  const seat: OwnerNavSeat =
    sp.seat === "EDITOR" || sp.seat === "NONE" ? sp.seat : "OWNER";
  return (
    <OwnerNavSidebar
      kase={{
        seat,
        theme: sp.theme === "dark" ? "dark" : "light",
        collapsed: sp.collapsed === "1",
      }}
    />
  );
}
